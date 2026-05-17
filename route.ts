import { NextRequest, NextResponse } from "next/server";
import * as cheerio from "cheerio";
import robotsParser from "robots-parser";
import dns from "node:dns/promises";
import net from "node:net";

export const runtime = "nodejs";
export const maxDuration = 60;

const USER_AGENT = "PureSEOChecker/1.0 (+https://vercel.app; respects robots.txt)";
const FETCH_TIMEOUT_MS = 15000;
const LINK_TIMEOUT_MS = 6000;
const MAX_HTML_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const BROKEN_LINK_SAMPLE_LIMIT = 20;

type Check = {
  category: string;
  id: string;
  label: string;
  passed: boolean;
  weight: number;
  deduction: number;
  details: string;
  evidence?: unknown;
};

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "cache-control": "no-store" } });
}

function banglaError(error: unknown): string {
  const msg = String((error as Error)?.message || error || "");
  if (msg.includes("Invalid URL")) return "URL সঠিক নয়";
  if (msg.includes("Only http/https")) return "শুধু http/https URL support করে";
  if (msg.includes("Private/local")) return "Security কারণে localhost/private IP audit করা যাবে না";
  if (msg.includes("DNS")) return "DNS error: domain খুঁজে পাওয়া যায়নি";
  if (msg.includes("aborted") || msg.includes("AbortError") || msg.includes("timeout")) return "Timeout: website সময়মতো response দেয়নি";
  if (msg.includes("Response too large")) return "Page size অনেক বড়, safety limit অতিক্রম করেছে";
  if (msg.includes("Too many redirects")) return "অনেক বেশি redirect হচ্ছে";
  if (msg.includes("Not an HTML")) return msg;
  if (msg.includes("robots.txt")) return msg;
  return msg || "Unknown error";
}

function normalizeUrl(input: string): string {
  let value = String(input || "").trim();
  if (!value) throw new Error("Invalid URL");
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http/https allowed");
  url.hash = "";
  return url.toString();
}

function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  if (net.isIP(ip) === 4) {
    const p = ip.split(".").map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 169 && p[1] === 254);
  }
  if (net.isIP(ip) === 6) {
    const v = ip.toLowerCase();
    return v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
  }
  return true;
}

async function assertSafePublicUrl(urlText: string) {
  const url = new URL(urlText);
  const host = url.hostname;
  if (host === "localhost" || host.endsWith(".localhost")) throw new Error("Private/local URL blocked for safety");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("Private/local URL blocked for safety");
    return;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length) throw new Error("DNS lookup failed");
  for (const record of records) {
    if (isPrivateIp(record.address)) throw new Error("Private/local network target blocked for safety");
  }
}

async function fetchLimited(url: string, init: RequestInit = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "user-agent": USER_AGENT,
        "accept": "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.8",
        ...(init.headers || {})
      }
    });
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_HTML_BYTES) throw new Error("Response too large");
          chunks.push(value);
        }
      }
    }
    const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    return { response, text: buffer.toString("utf8"), bytes: total };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFollowingRedirects(startUrl: string) {
  let currentUrl = startUrl;
  const chain: { url: string; status: number }[] = [];
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await assertSafePublicUrl(currentUrl);
    const started = Date.now();
    const page = await fetchLimited(currentUrl);
    const loadMs = Date.now() - started;
    const status = page.response.status;
    chain.push({ url: currentUrl, status });
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = page.response.headers.get("location");
      if (!location) return { ...page, finalUrl: currentUrl, loadMs, chain };
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { ...page, finalUrl: currentUrl, loadMs, chain };
  }
  throw new Error("Too many redirects");
}

async function checkRobots(url: string) {
  const parsed = new URL(url);
  const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
  try {
    await assertSafePublicUrl(robotsUrl);
    const result = await fetchLimited(robotsUrl, { headers: { accept: "text/plain,*/*" } }, 8000);
    if (result.response.status >= 400) {
      return { available: false, allowed: true, url: robotsUrl, status: result.response.status, note: "robots.txt পাওয়া যায়নি; audit চালানো হচ্ছে" };
    }
    const robots = robotsParser(robotsUrl, result.text);
    const allowed = robots.isAllowed(url, USER_AGENT) !== false;
    return { available: true, allowed, url: robotsUrl, status: result.response.status, note: allowed ? "robots.txt crawl allow করছে" : "robots.txt এই URL crawl করতে disallow করেছে" };
  } catch {
    return { available: false, allowed: true, url: robotsUrl, status: null, note: "robots.txt check করা যায়নি; audit চালানো হচ্ছে" };
  }
}

async function checkSitemap(url: string) {
  const parsed = new URL(url);
  const sitemapUrl = `${parsed.protocol}//${parsed.host}/sitemap.xml`;
  try {
    await assertSafePublicUrl(sitemapUrl);
    const result = await fetchLimited(sitemapUrl, { headers: { accept: "application/xml,text/xml,*/*" } }, 8000);
    const found = result.response.status >= 200 && result.response.status < 400 && result.text.trim().length > 20;
    return { found, url: sitemapUrl, status: result.response.status };
  } catch {
    return { found: false, url: sitemapUrl, status: null };
  }
}

function cleanText(value: unknown): string { return String(value || "").replace(/\s+/g, " ").trim(); }
function textLength(value: unknown): number { return cleanText(value).length; }
function addCheck(checks: Check[], category: string, id: string, label: string, passed: boolean, weight: number, details: string, evidence?: unknown) {
  checks.push({ category, id, label, passed: Boolean(passed), weight, deduction: passed ? 0 : weight, details, evidence });
}
function getAttr($: cheerio.CheerioAPI, selector: string, attr: string): string { return cleanText($(selector).first().attr(attr)); }
function unique(values: string[]) { return Array.from(new Set(values.filter(Boolean))); }

async function bestEffortBrokenLinks($: cheerio.CheerioAPI, baseUrl: string) {
  const links: string[] = [];
  $("a[href]").each((_, element) => {
    const href = cleanText($(element).attr("href"));
    if (!href) return;
    if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) return;
    try {
      const absolute = new URL(href, baseUrl).toString();
      if (absolute.startsWith("http://") || absolute.startsWith("https://")) links.push(absolute);
    } catch {}
  });
  const sample = unique(links).slice(0, BROKEN_LINK_SAMPLE_LIMIT);
  const broken: { url: string; status?: number; reason?: string }[] = [];
  for (const link of sample) {
    try {
      await assertSafePublicUrl(link);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), LINK_TIMEOUT_MS);
      const res = await fetch(link, { method: "HEAD", redirect: "manual", signal: controller.signal, headers: { "user-agent": USER_AGENT, "accept": "*/*" } });
      clearTimeout(timer);
      if (res.status >= 400) broken.push({ url: link, status: res.status });
    } catch {}
  }
  return { checked: sample.length, broken };
}

function calculateScore(checks: Check[]) {
  const weighted = checks.filter((check) => check.weight > 0);
  const totalWeight = weighted.reduce((sum, check) => sum + check.weight, 0);
  const totalDeduction = weighted.reduce((sum, check) => sum + check.deduction, 0);
  const score = Math.max(0, Math.round(100 - (totalDeduction / totalWeight) * 100));
  const byCategory: Record<string, { total: number; lost: number; passed: number; failed: number; score: number }> = {};
  for (const check of weighted) {
    if (!byCategory[check.category]) byCategory[check.category] = { total: 0, lost: 0, passed: 0, failed: 0, score: 0 };
    byCategory[check.category].total += check.weight;
    byCategory[check.category].lost += check.deduction;
    check.passed ? byCategory[check.category].passed++ : byCategory[check.category].failed++;
  }
  for (const key of Object.keys(byCategory)) {
    const item = byCategory[key];
    item.score = Math.max(0, Math.round(100 - (item.lost / item.total) * 100));
  }
  return { score, byCategory };
}
function grade(score: number) { if (score >= 90) return "A"; if (score >= 80) return "B"; if (score >= 70) return "C"; if (score >= 60) return "D"; return "F"; }

async function auditUrl(rawUrl: string) {
  const url = normalizeUrl(rawUrl);
  await assertSafePublicUrl(url);
  const robots = await checkRobots(url);
  if (robots.allowed === false) {
    return { inputUrl: rawUrl, url, finalUrl: url, status: "blocked", score: 0, grade: "N/A", error: "robots.txt এই URL crawl করতে disallow করেছে", robots, checks: [], notMeasured: ["Backlinks", "Keyword ranking", "Google real index status", "CrUX field data"] };
  }
  const [sitemap, page] = await Promise.all([checkSitemap(url), fetchFollowingRedirects(url)]);
  const contentType = page.response.headers.get("content-type") || "";
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) throw new Error(`Not an HTML page: ${contentType || "unknown content-type"}`);
  const $ = cheerio.load(page.text);
  const checks: Check[] = [];
  const finalUrl = page.finalUrl;
  const finalOrigin = new URL(finalUrl).origin;
  const title = cleanText($("title").first().text());
  const titleLen = textLength(title);
  const description = getAttr($, 'meta[name="description"]', "content");
  const descriptionLen = textLength(description);
  const canonical = getAttr($, 'link[rel="canonical"]', "href");
  const viewport = getAttr($, 'meta[name="viewport"]', "content");
  const robotsMeta = getAttr($, 'meta[name="robots"]', "content").toLowerCase();
  const h1s = $("h1").map((_, el) => cleanText($(el).text())).get().filter(Boolean);
  const h2s = $("h2").map((_, el) => cleanText($(el).text())).get().filter(Boolean);
  const h3s = $("h3").map((_, el) => cleanText($(el).text())).get().filter(Boolean);
  const images = $("img").toArray();
  const imagesWithAlt = images.filter((el) => textLength($(el).attr("alt")) > 0).length;
  const lazyImages = images.filter((el) => cleanText($(el).attr("loading")).toLowerCase() === "lazy").length;
  const linkHrefs = $("a[href]").map((_, el) => cleanText($(el).attr("href"))).get().filter(Boolean);
  let internalLinks = 0, externalLinks = 0;
  for (const href of linkHrefs) {
    try { const absolute = new URL(href, finalUrl); if (!absolute.protocol.startsWith("http")) continue; absolute.origin === finalOrigin ? internalLinks++ : externalLinks++; } catch {}
  }
  const ogTags = $('meta[property^="og:"]').length;
  const twitterTags = $('meta[name^="twitter:"]').length;
  const ogImage = getAttr($, 'meta[property="og:image"]', "content");
  const twitterImage = getAttr($, 'meta[name="twitter:image"]', "content");
  const jsonLdBlocks = $('script[type="application/ld+json"]').map((_, el) => $(el).contents().text()).get();
  let jsonLdErrors = 0;
  for (const block of jsonLdBlocks) { try { JSON.parse(block.trim()); } catch { jsonLdErrors++; } }
  const htmlLang = cleanText($("html").attr("lang"));
  const hreflangs = $('link[rel="alternate"][hreflang]').length;
  const mixedContent = $("img[src],script[src],link[href]").toArray().some((el) => {
    const src = cleanText($(el).attr("src") || $(el).attr("href"));
    return finalUrl.startsWith("https://") && src.startsWith("http://");
  });
  const scripts = $("script[src]").toArray();
  const scriptsAsyncOrDefer = scripts.filter((el) => $(el).attr("defer") !== undefined || $(el).attr("async") !== undefined).length;
  const resourceHints = $('link[rel="preload"],link[rel="preconnect"],link[rel="dns-prefetch"]').length;
  const compression = cleanText(page.response.headers.get("content-encoding"));

  addCheck(checks, "On-page SEO", "title_exists", "Title tag আছে", !!title, 5, "Title search result এবং browser tab-এ গুরুত্বপূর্ণ", title);
  addCheck(checks, "On-page SEO", "title_length", "Title length ভালো", titleLen >= 25 && titleLen <= 65, 4, `Title length ${titleLen}; সাধারণত 25–65 character ভালো`, title);
  addCheck(checks, "On-page SEO", "meta_description", "Meta description আছে", !!description, 5, "Search snippet বোঝাতে description helpful", description);
  addCheck(checks, "On-page SEO", "meta_description_length", "Description length ভালো", descriptionLen >= 70 && descriptionLen <= 170, 3, `Description length ${descriptionLen}; সাধারণত 70–170 character ভালো`, description);
  addCheck(checks, "On-page SEO", "single_h1", "একটা clear H1 আছে", h1s.length === 1, 5, `H1 count: ${h1s.length}`, h1s.slice(0, 5));
  addCheck(checks, "On-page SEO", "h2_present", "H2 heading আছে", h2s.length > 0, 3, `H2 count: ${h2s.length}; H3 count: ${h3s.length}`, { h2s: h2s.slice(0, 5), h3s: h3s.slice(0, 5) });
  addCheck(checks, "On-page SEO", "image_alt", "Image alt coverage ভালো", images.length === 0 || imagesWithAlt / images.length >= 0.8, 4, `${imagesWithAlt}/${images.length} images have alt text`);
  addCheck(checks, "On-page SEO", "internal_links", "Internal links আছে", internalLinks > 0, 3, `Internal links: ${internalLinks}`);
  addCheck(checks, "On-page SEO", "lang_attr", "HTML lang attribute আছে", !!htmlLang, 3, `lang="${htmlLang || ""}"`, htmlLang);

  addCheck(checks, "Technical SEO", "https", "HTTPS ব্যবহার হচ্ছে", finalUrl.startsWith("https://"), 4, "HTTPS trust/security-এর জন্য দরকার", finalUrl);
  addCheck(checks, "Technical SEO", "status_ok", "HTTP status OK", page.response.status >= 200 && page.response.status < 300, 4, `Status: ${page.response.status}`, page.chain);
  addCheck(checks, "Technical SEO", "canonical", "Canonical tag আছে", !!canonical, 3, "Duplicate URL issue কমাতে canonical helpful", canonical);
  addCheck(checks, "Technical SEO", "robots_allowed", "robots.txt crawl allow করছে", robots.allowed !== false, 4, robots.note, robots);
  addCheck(checks, "Technical SEO", "sitemap", "sitemap.xml পাওয়া গেছে", sitemap.found, 3, `Sitemap status: ${sitemap.status || "not found"}`, sitemap);
  addCheck(checks, "Technical SEO", "no_noindex", "Noindex নেই", !robotsMeta.includes("noindex"), 3, `robots meta: ${robotsMeta || "none"}`, robotsMeta);
  addCheck(checks, "Technical SEO", "redirects_reasonable", "Redirect chain reasonable", page.chain.length <= 3, 2, `Redirect chain length: ${page.chain.length}`, page.chain);
  addCheck(checks, "Technical SEO", "mixed_content", "Mixed content নেই", !mixedContent, 2, "HTTPS page-এ HTTP asset থাকলে issue হতে পারে");

  addCheck(checks, "Performance", "fetch_time", "Server fetch time ভালো", page.loadMs <= 2500, 5, `Server fetch time: ${page.loadMs}ms`);
  addCheck(checks, "Performance", "html_size", "HTML size reasonable", page.bytes <= 500_000, 4, `HTML size: ${Math.round(page.bytes / 1024)} KB`);
  addCheck(checks, "Performance", "compression", "Compression enabled", !!compression, 4, `content-encoding: ${compression || "none"}`, compression);
  addCheck(checks, "Performance", "lazy_images", "Lazy loading images ব্যবহার হয়েছে", images.length === 0 || lazyImages / images.length >= 0.3, 3, `${lazyImages}/${images.length} images use loading="lazy"`);
  addCheck(checks, "Performance", "resource_hints", "Resource hints আছে", resourceHints > 0, 2, `preload/preconnect/dns-prefetch count: ${resourceHints}`);
  addCheck(checks, "Performance", "script_defer", "Scripts async/defer ব্যবহার করছে", scripts.length === 0 || scriptsAsyncOrDefer / scripts.length >= 0.5, 2, `${scriptsAsyncOrDefer}/${scripts.length} scripts use async/defer`);

  addCheck(checks, "Accessibility", "viewport", "Mobile viewport meta আছে", !!viewport, 3, "Responsive/mobile page-এর জন্য viewport দরকার", viewport);
  addCheck(checks, "Accessibility", "buttons_names", "Buttons accessible name আছে", $("button").toArray().every((el) => textLength($(el).text()) || textLength($(el).attr("aria-label"))), 2, "Button text/aria-label screen reader-এর জন্য দরকার");
  addCheck(checks, "Accessibility", "form_labels", "Form labels আছে", $("input").length === 0 || $("label").length > 0 || $("input[aria-label]").length > 0, 2, "Input label usability/accessibility improve করে");
  addCheck(checks, "Accessibility", "favicon", "Favicon আছে", $('link[rel="icon"],link[rel="shortcut icon"],link[rel="apple-touch-icon"]').length > 0, 1, "Branding/trust-এর জন্য helpful");
  addCheck(checks, "Accessibility", "language_signal", "Language signal আছে", !!htmlLang || hreflangs > 0, 2, `html lang: ${htmlLang || "none"}, hreflang count: ${hreflangs}`);

  addCheck(checks, "Structured/Social", "jsonld", "JSON-LD structured data আছে", jsonLdBlocks.length > 0, 3, `JSON-LD blocks: ${jsonLdBlocks.length}`);
  addCheck(checks, "Structured/Social", "jsonld_valid", "JSON-LD valid", jsonLdBlocks.length === 0 || jsonLdErrors === 0, 2, `JSON-LD parse errors: ${jsonLdErrors}`);
  addCheck(checks, "Structured/Social", "og", "Open Graph tags আছে", ogTags >= 3, 2, `OG tags: ${ogTags}`);
  addCheck(checks, "Structured/Social", "twitter", "Twitter card tags আছে", twitterTags >= 2, 1, `Twitter tags: ${twitterTags}`);
  addCheck(checks, "Structured/Social", "social_image", "Social share image আছে", !!ogImage || !!twitterImage, 2, "Share preview image-এর জন্য og:image/twitter:image দরকার", { ogImage, twitterImage });

  const brokenLinks = await bestEffortBrokenLinks($, finalUrl);
  checks.push({ category: "Technical SEO", id: "broken_links_sample", label: "Broken links sample check", passed: brokenLinks.broken.length === 0, weight: 0, deduction: 0, details: `Checked ${brokenLinks.checked} links; broken found: ${brokenLinks.broken.length}`, evidence: brokenLinks });
  const scoreData = calculateScore(checks);
  const failedChecks = checks.filter((check) => check.weight > 0 && !check.passed);
  return {
    inputUrl: rawUrl, url, finalUrl, status: "completed", httpStatus: page.response.status, contentType,
    score: scoreData.score, grade: grade(scoreData.score), byCategory: scoreData.byCategory, issueCount: failedChecks.length, checks,
    metrics: { loadMs: page.loadMs, htmlKB: Math.round(page.bytes / 1024), titleLength: titleLen, descriptionLength: descriptionLen, h1Count: h1s.length, h2Count: h2s.length, h3Count: h3s.length, images: images.length, imageAltCoverage: images.length ? Math.round((imagesWithAlt / images.length) * 100) : 100, internalLinks, externalLinks, redirects: page.chain.length - 1, compression: compression || "none", jsonLdBlocks: jsonLdBlocks.length, ogTags, twitterTags },
    robots, sitemap,
    notMeasured: ["Backlinks - external backlink database/API ছাড়া pure ভাবে জানা যায় না", "Keyword ranking - search result scraping reliable/allowed নয়", "Google real index status - Google Search Console/API ছাড়া নিশ্চিত নয়", "CrUX/Core Web Vitals field data - real user field data API ছাড়া measured নয়"],
    recommendations: failedChecks.sort((a, b) => b.weight - a.weight).slice(0, 15).map((check) => ({ title: check.label, category: check.category, priority: check.weight >= 4 ? "High" : check.weight >= 2 ? "Medium" : "Low", reason: check.details }))
  };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const rawUrl = String(body?.url || "");
    if (!rawUrl.trim()) return json({ status: "failed", error: "URL দিন" }, 400);
    const result = await auditUrl(rawUrl);
    return json(result);
  } catch (error) {
    return json({ status: "failed", score: 0, grade: "N/A", error: banglaError(error), checks: [] }, 200);
  }
}
