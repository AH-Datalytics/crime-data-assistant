// Explain-mode run over every label row (no exclusions): per-id seconds (ms), reply sha (same JSON as probe-setting), full reply, and the explain record (read, rules, dropped, caught, ignored). Replies are unchanged by explain. Resumable.
// (limit from PROBE_TIMEOUT_MS, restart on process exited|no answer within) Scratch probe (not in the repo): per-id seconds, per-SQL seconds and the full answer output, for before/after on one build.
import fs from "node:fs";
import { createHash } from "node:crypto";
const R = process.cwd().replace(/\\/g, "/");
const arg = (n: string, d?: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const labelsFile = arg("--labels")!, outFile = arg("--out")!, sqlFile = arg("--sqllog") ?? (outFile + ".sql.log"), relFile = arg("--release-file")!;
const need = (n: string) => { const v = process.env[n]; if (!v) throw new Error(`${n} is not set (no default path: set it before running)`); return v; };
const root = need("RUN_NIBRS_ROOT");
const crimeIndex = need("RUN_CRIMEINDEX");
const python = need("RUN_PYTHON");
const mod = (p: string) => require(`${R}/${p}`);
const { shadowAnswer, shadowFollowUp } = mod("lib/nibrs-shadow/answer");
const { explainReset, explainSnapshot } = mod("lib/nibrs-shadow/explain");
const { startReaderClock, noteDatabaseTime } = mod("lib/reader-deadline");
const { loadPlaceIndex } = mod("lib/nibrs-shadow/places");
const { duckdbExecutor } = mod("lib/nibrs-shadow/duckdb");
const { historicalBuildAt } = mod("lib/nibrs-shadow/historical");
const { shrBuildAt } = mod("lib/nibrs-shadow/shr");
const { hateBuildAt } = mod("lib/nibrs-shadow/hate");
const { currentBuildAt } = mod("lib/nibrs-shadow/current");
const { loadNibrsRelease } = mod("lib/nibrs-shadow/release");
const { released: _r, ...release } = loadNibrsRelease(relFile, root);
let exec = duckdbExecutor(python, { timeoutMs: Number(process.env.PROBE_TIMEOUT_MS ?? "3600000"), memoryLimit: process.env.SCORECARD_DUCKDB_MEMORY ?? "8GB", threads: Number(process.env.SCORECARD_DUCKDB_THREADS ?? "6") });
let cur = "";
const execute = (sql: string) => {
  const t = Date.now();
  try { return exec(sql); } finally {
    const ms = Date.now() - t; noteDatabaseTime(ms);
    if (process.env.PROBE_SAVE && ms > Number(process.env.PROBE_MIN ?? "5000")) fs.writeFileSync(`${process.env.PROBE_SAVE}/${cur}-${createHash("sha1").update(sql).digest("hex").slice(0, 10)}.sql`, sql);
    fs.appendFileSync(sqlFile, JSON.stringify({ id: cur, ms, len: sql.length, head: sql.slice(0, 160).replace(/\s+/g, " "), h: createHash("sha1").update(sql).digest("hex").slice(0, 10) }) + "\n");
  }
};
const deps = {
  places: loadPlaceIndex(), release: { ...release, asOf: "2026-11-04" },
  target: { root, builtYears: [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], arrestYears: [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026] },
  execute, historical: historicalBuildAt(crimeIndex), current: currentBuildAt(crimeIndex, execute), shr: shrBuildAt(need("RUN_SHR")), hate: hateBuildAt(process.env.NIBRS_HATE_ROOT || undefined),
};
const ids = arg("--idsfile") ? new Set(fs.readFileSync(arg("--idsfile")!, "utf8").trim().split(",")) : arg("--ids") ? new Set(arg("--ids")!.split(",")) : null;
const raw = JSON.parse(fs.readFileSync(labelsFile, "utf8"));
const labels: any[] = (Array.isArray(raw) ? raw : raw.labels).filter((l: any) => (!ids || ids.has(l.id)));
const done = new Set<string>();
if (fs.existsSync(outFile)) for (const ln of fs.readFileSync(outFile, "utf8").split("\n")) { try { done.add(JSON.parse(ln).id); } catch { /* */ } }
const rep = (_k: string, v: unknown) => typeof v === "bigint" ? `${v}n` : v;
let n = 0; let ex: any = null;
for (const l of labels) {
  if (done.has(l.id)) continue;
  cur = l.id; ex = null; startReaderClock(150000);
  const t = Date.now(); let out: string;
  try { explainReset(l.question); const o = l.kind === "follow-up" && l.previous ? shadowFollowUp(l.previous, l.question, deps) : shadowAnswer(l.question, deps); out = JSON.stringify(o, rep) ?? "undefined"; ex = explainSnapshot(); }
  catch (e) { out = "ERROR " + String(e).slice(0, 300); if (/process exited|no answer within/.test(out)) { fs.appendFileSync(outFile + ".crash", l.id + "\n"); try { exec.close(); } catch { /* */ } exec = duckdbExecutor(python, { timeoutMs: Number(process.env.PROBE_TIMEOUT_MS ?? "3600000"), memoryLimit: process.env.SCORECARD_DUCKDB_MEMORY ?? "8GB", threads: Number(process.env.SCORECARD_DUCKDB_THREADS ?? "6") }); out = "RETRY"; } }
  if (out === "RETRY") { /* redo once */ try { explainReset(l.question); const o = l.kind === "follow-up" && l.previous ? shadowFollowUp(l.previous, l.question, deps) : shadowAnswer(l.question, deps); out = JSON.stringify(o, rep) ?? "undefined"; ex = explainSnapshot(); } catch (e) { out = "ERROR " + String(e).slice(0, 300); } }
  startReaderClock(null);
  fs.appendFileSync(outFile, JSON.stringify({ id: l.id, kind: l.kind, ms: Date.now() - t, sha: createHash("sha256").update(out).digest("hex"), out, explain: ex }, rep) + "\n");
  if (++n % 200 === 0) console.log(`${n} of ${labels.length}`);
}
exec.close();
console.log("done", n);




