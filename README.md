# Vercel Pure SEO Checker

No login, no paid SEO API. Deploy to GitHub + Vercel.

## Local test

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Deploy to Vercel

1. Create a GitHub repo.
2. Upload/push all files from this folder.
3. In Vercel, import that GitHub repo.
4. Framework preset: Next.js.
5. Build command: `npm run build`.
6. Output directory: leave default.
7. Deploy.

## Why this version works on Vercel

Vercel serverless functions should not rely on a long-running local queue or in-memory background worker. So this app audits each URL with a separate `/api/audit` request from the browser. That means 1–15 URLs can run as a batch in the UI, while the backend stays deploy-safe.

## What is measured

- HTTP status, redirects, HTTPS
- Title/meta description/H1/H2/canonical
- Image alt coverage
- Internal/external links
- Robots.txt permission
- Sitemap.xml discovery
- Noindex/nofollow signals
- Viewport/mobile basics
- Open Graph/Twitter social tags
- JSON-LD structured data validity
- Language/hreflang signals
- Response size and rough server fetch time
- Best-effort broken link sample

## What is NOT measured without external data

This tool does not fake backlinks, keyword ranking, real Google index status, real user Core Web Vitals/CrUX, or competitor keyword difficulty. Those need external databases, Google Search Console, or field-data APIs.

## Safety

- Blocks localhost/private IP targets to reduce SSRF risk
- Allows only http/https URLs
- Manual redirect limit
- Request timeout
- Response size limit
- Respects robots.txt; if crawling is disallowed, result is blocked instead of bypassed
- No proxy rotation, CAPTCHA bypass, or anti-block evasion
