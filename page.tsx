"use client";

import { useMemo, useState } from "react";

type AuditResult = {
  inputUrl?: string;
  url?: string;
  finalUrl?: string;
  status: "idle" | "pending" | "running" | "completed" | "failed" | "blocked";
  score?: number;
  grade?: string;
  error?: string;
  httpStatus?: number;
  issueCount?: number;
  byCategory?: Record<string, { total: number; lost: number; passed: number; failed: number; score: number }>;
  checks?: Array<{ category: string; id: string; label: string; passed: boolean; weight: number; deduction: number; details: string; evidence?: unknown }>;
  metrics?: Record<string, any>;
  robots?: unknown;
  sitemap?: unknown;
  notMeasured?: string[];
  recommendations?: Array<{ title: string; category: string; priority: string; reason: string }>;
};

function splitUrls(text: string) { return text.split(/\n|,/).map((line) => line.trim()).filter(Boolean).slice(0, 15); }
function scoreClass(score?: number) { if (typeof score !== "number") return "muted"; if (score >= 80) return "good"; if (score >= 60) return "warn"; return "bad"; }
function gradeText(result: AuditResult) { if (result.status === "running") return "Running"; if (result.status === "pending") return "Pending"; if (result.status === "failed") return "Failed"; if (result.status === "blocked") return "Blocked"; return result.grade || "-"; }
function toCsv(results: AuditResult[]) {
  const rows = [["Input URL","Final URL","Status","HTTP","Score","Grade","Issues","Load ms","HTML KB","Title length","Description length","H1","H2","Images","Image alt %","Internal links","External links","Error"], ...results.map((r) => [r.inputUrl || r.url || "", r.finalUrl || "", r.status || "", String(r.httpStatus || ""), String(r.score ?? ""), r.grade || "", String(r.issueCount ?? ""), String(r.metrics?.loadMs ?? ""), String(r.metrics?.htmlKB ?? ""), String(r.metrics?.titleLength ?? ""), String(r.metrics?.descriptionLength ?? ""), String(r.metrics?.h1Count ?? ""), String(r.metrics?.h2Count ?? ""), String(r.metrics?.images ?? ""), String(r.metrics?.imageAltCoverage ?? ""), String(r.metrics?.internalLinks ?? ""), String(r.metrics?.externalLinks ?? ""), r.error || ""] )];
  return rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
}
function download(filename: string, text: string, type: string) { const blob = new Blob([text], { type }); const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url); }

export default function Home() {
  const [input, setInput] = useState("https://example.com\nhttps://www.wikipedia.org");
  const [results, setResults] = useState<AuditResult[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "checks" | "recommendations" | "raw">("overview");
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("Ready");
  const selected = selectedIndex === null ? null : results[selectedIndex];
  const doneCount = results.filter((r) => ["completed", "failed", "blocked"].includes(r.status)).length;
  const averageScore = useMemo(() => { const scores = results.map((r) => r.score).filter((v): v is number => typeof v === "number"); if (!scores.length) return 0; return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length); }, [results]);

  async function runAudit() {
    const urls = splitUrls(input);
    if (!urls.length) return alert("কমপক্ষে ১টা URL দিন");
    if (urls.length > 15) return alert("সর্বোচ্চ ১৫টা URL দেওয়া যাবে");
    setRunning(true); setSelectedIndex(null); setActiveTab("overview"); setMessage("Audit শুরু হয়েছে...");
    const initial: AuditResult[] = urls.map((url) => ({ inputUrl: url, url, status: "pending" }));
    setResults(initial);
    let completed = 0; const nextResults = [...initial];
    async function auditOne(url: string, index: number) {
      nextResults[index] = { ...nextResults[index], status: "running" }; setResults([...nextResults]);
      try {
        const response = await fetch("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
        const data = await response.json();
        nextResults[index] = { ...data, inputUrl: url, status: data.status || "failed" };
      } catch (error) {
        nextResults[index] = { inputUrl: url, url, status: "failed", score: 0, grade: "N/A", error: error instanceof Error ? error.message : "Network error" };
      }
      completed += 1; setResults([...nextResults]); setMessage(`Progress: ${completed}/${urls.length} complete`);
    }
    const concurrency = 3; let cursor = 0;
    async function worker() { while (cursor < urls.length) { const index = cursor++; await auditOne(urls[index], index); } }
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
    setRunning(false); setMessage("Audit complete. Summary থেকে URL click করে full detail দেখুন।");
    try { localStorage.setItem("pure-seo-last-report", JSON.stringify({ createdAt: new Date().toISOString(), results: nextResults })); } catch {}
  }
  function loadLastReport() { try { const raw = localStorage.getItem("pure-seo-last-report"); if (!raw) return alert("Previous report পাওয়া যায়নি"); const data = JSON.parse(raw); setResults(data.results || []); setSelectedIndex(null); setMessage(`Loaded previous report: ${data.createdAt || ""}`); } catch { alert("Previous report load করা যায়নি"); } }
  function exportJson() { download("seo-report.json", JSON.stringify(results, null, 2), "application/json"); }
  function exportCsv() { download("seo-report.csv", toCsv(results), "text/csv"); }
  return (
    <main>
      <section className="hero"><div><p className="eyebrow">GitHub + Vercel Deployable · No Paid API · Transparent Score</p><h1>Pure SEO Checker</h1><p className="subtitle">১–১৫টা URL দিন। প্রতিটা site serverless backend দিয়ে live HTML audit হবে, summary score দেখাবে, তারপর যেকোনো result খুলে full details দেখা যাবে।</p></div><div className="heroCard"><span>Average</span><strong className={scoreClass(averageScore)}>{results.length ? averageScore : "--"}</strong><small>{doneCount}/{results.length || 0} done</small></div></section>
      <section className="wrap"><div className="panel inputPanel"><div className="panelHeader"><div><h2>Website links</h2><p>Line-by-line বা comma দিয়ে URL দিন। সর্বোচ্চ ১৫টা।</p></div><div className="actions"><button className="secondary" onClick={() => setInput("https://example.com\nhttps://www.wikipedia.org\nhttps://nextjs.org")} disabled={running}>Sample</button><button className="secondary" onClick={loadLastReport} disabled={running}>Last report</button></div></div><textarea value={input} onChange={(event) => setInput(event.target.value)} /><div className="actions"><button onClick={runAudit} disabled={running}>{running ? "Checking..." : "SEO Check Start"}</button><button className="secondary" onClick={exportJson} disabled={!results.length || running}>JSON Export</button><button className="secondary" onClick={exportCsv} disabled={!results.length || running}>CSV Export</button></div><p className="notice">Pure score মানে live page evidence থেকে transparent calculation। Backlinks, Google real index status, keyword ranking, CrUX field data fake করে দেখানো হবে না।</p></div>
      <div className="status">{message}</div><div className="grid"><section className="panel"><div className="panelHeader"><div><h2>Summary</h2><p>যেটা দেখতে চান, card click করুন।</p></div></div><div className="cards">{!results.length && <div className="empty">Audit result এখানে দেখাবে।</div>}{results.map((result, index) => { const score = result.score ?? 0; const done = ["completed", "failed", "blocked"].includes(result.status); return <button key={`${result.inputUrl}-${index}`} className={`resultCard ${selectedIndex === index ? "active" : ""}`} onClick={() => { setSelectedIndex(index); setActiveTab("overview"); }}><div className="cardTop"><div><strong>{result.finalUrl || result.url || result.inputUrl}</strong><span>{result.status}{typeof result.issueCount === "number" ? ` · Issues: ${result.issueCount}` : ""}</span></div><div className="scoreBox"><b className={scoreClass(score)}>{done ? score : "…"}</b><small>{gradeText(result)}</small></div></div><div className="progress"><i style={{ width: `${done ? score : result.status === "running" ? 55 : 20}%` }} /></div>{result.error && <em className="errorText">{result.error}</em>}</button>; })}</div></section>
      <section className="panel detailPanel"><div className="panelHeader"><div><h2>Full details</h2><p>কেন score এমন হলো—এখানে সব evidence থাকবে।</p></div></div>{!selected && <div className="empty big">Summary থেকে কোনো URL select করুন।</div>}{selected && <div><div className="tabs">{(["overview", "checks", "recommendations", "raw"] as const).map((tab) => <button key={tab} className={activeTab === tab ? "tab active" : "tab"} onClick={() => setActiveTab(tab)}>{tab}</button>)}</div>{activeTab === "overview" && <Overview result={selected} />}{activeTab === "checks" && <Checks result={selected} />}{activeTab === "recommendations" && <Recommendations result={selected} />}{activeTab === "raw" && <pre>{JSON.stringify(selected, null, 2)}</pre>}</div>}</section></div></section>
    </main>
  );
}
function Overview({ result }: { result: AuditResult }) { if (result.status === "failed" || result.status === "blocked") return <div className="empty big"><h3>{result.status === "blocked" ? "Blocked by robots.txt" : "Audit failed"}</h3><p>{result.error || "Unknown error"}</p></div>; return <div><div className="detailHero"><div><h3>{result.finalUrl || result.url}</h3><p>HTTP {result.httpStatus || "-"} · Grade {result.grade || "-"} · Issues {result.issueCount ?? "-"}</p></div><strong className={scoreClass(result.score)}>{result.score ?? "--"}</strong></div><div className="kpis"><Kpi label="Load time" value={`${result.metrics?.loadMs ?? "-"}ms`} /><Kpi label="HTML size" value={`${result.metrics?.htmlKB ?? "-"}KB`} /><Kpi label="Title length" value={result.metrics?.titleLength ?? "-"} /><Kpi label="Description length" value={result.metrics?.descriptionLength ?? "-"} /><Kpi label="H1 count" value={result.metrics?.h1Count ?? "-"} /><Kpi label="Image alt" value={`${result.metrics?.imageAltCoverage ?? "-"}%`} /><Kpi label="Internal links" value={result.metrics?.internalLinks ?? "-"} /><Kpi label="External links" value={result.metrics?.externalLinks ?? "-"} /></div><h3>Category score</h3><div className="checkList">{Object.entries(result.byCategory || {}).map(([name, item]) => <div className="check" key={name}><div className="checkHead"><strong>{name}</strong><b className={scoreClass(item.score)}>{item.score}</b></div><span>Passed: {item.passed} · Failed: {item.failed}</span><div className="progress"><i style={{ width: `${item.score}%` }} /></div></div>)}</div><h3>Not measured</h3><div className="checkList">{(result.notMeasured || []).map((item) => <div className="check" key={item}><span>{item}</span></div>)}</div></div>; }
function Kpi({ label, value }: { label: string; value: React.ReactNode }) { return <div className="kpi"><span>{label}</span><strong>{value}</strong></div>; }
function Checks({ result }: { result: AuditResult }) { if (!result.checks?.length) return <div className="empty">No checks available.</div>; return <div className="checkList">{result.checks.map((check) => <div className="check" key={check.id}><div className="checkHead"><strong className={check.passed ? "good" : "bad"}>{check.passed ? "PASS" : "FAIL"} · {check.label}</strong><b>Weight {check.weight} · Deduction {check.deduction}</b></div><span>{check.category} · {check.details}</span>{check.evidence !== undefined && <pre>{JSON.stringify(check.evidence, null, 2)}</pre>}</div>)}</div>; }
function Recommendations({ result }: { result: AuditResult }) { if (!result.recommendations?.length) return <div className="empty big">বড় কোনো issue পাওয়া যায়নি।</div>; return <div className="checkList">{result.recommendations.map((item, index) => <div className="check" key={`${item.title}-${index}`}><div className="checkHead"><strong>{item.title}</strong><b>{item.priority}</b></div><span>{item.category} · {item.reason}</span></div>)}</div>; }
