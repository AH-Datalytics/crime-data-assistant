// Explain-run post-processing (no engine run, reads files only).
//   node explain-report.js <explain-4379.jsonl> <labels-4379.json> <outdir> [baseline2925.jsonl] [full1344.csv]
// Writes: explain-rows.csv (one row per question: words read, words ignored, rule path, final rule, seconds),
//         explain-by-cause.md (rows grouped by outcome kind then final rule, count, median/total seconds, 3 examples),
//         explain-identity.txt (reply sha vs the FREEZE13 2,925 baseline; outcome+text vs the 1,344 csv), explain-timing.txt.
const fs = require("fs"), path = require("path");
const [rowsFile, labelsFile, outDir, baseFile, fullFile] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const rows = fs.readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const raw = JSON.parse(fs.readFileSync(labelsFile, "utf8")); const labels = Array.isArray(raw) ? raw : raw.labels;
const q = new Map(labels.map((l) => [l.id, l]));
const csv = (v) => '"' + String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ") + '"';
const outcome = (r) => { try { const o = JSON.parse(r.out); return { kind: o.kind ?? "?", reason: o.reason ?? "", text: o }; } catch { return { kind: /^ERROR/.test(r.out) ? "error" : "unparsed", reason: "", text: null }; } };
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// Optional plain-words labels for rule names: JSON {"fromLedger.CLARIFY_6": "asks which Los Angeles"} next to this script (rule-labels.json) or a 6th argument.
// Plain-words labels now come from the engine itself (each row's explain.plain, built from explain-labels.ts); no side file.
const ignoredAll = (e) => e.ignored || [];
const norm = (s) => String(s ?? "").toLowerCase().replace(/[_\-]/g, " ");
const words = (s) => (norm(s).match(/[a-z0-9]{3,}/g) || []).filter((w) => !["the", "and", "for", "city", "cities", "county", "state"].includes(w));
/** Partial read-vs-used check: place, measure, period, filter, grouping and statistic parts against the reply's meaning block. Returns "text (concept)" for parts not found. */
function readNotUsed(read, m) {
  const out = [];
  const placeBlob = norm(JSON.stringify(m.places || [])), measureBlob = norm(JSON.stringify(m.measures || [])), filterBlob = norm(JSON.stringify(m.filters || []));
  const years = []; for (const k of [m.period?.from, m.period?.to]) { const y = /^(\d{4})/.exec(k || ""); if (y) years.push(+y[1]); }
  for (const p of read) {
    if (!["recognized", "applied"].includes(p.state)) continue;
    const t = p.text.trim(), v = p.value && !/^(unspecified|top:|percapita)$/.test(p.value) ? p.value : "";
    let ok = true;
    if (p.concept === "place" && /^region:/.test(p.value || "")) ok = (m.places || []).length > 1 && (m.places || []).every((x) => x.kind === "state");
    else if (p.concept === "place") ok = words(t + " " + v).some((w) => placeBlob.includes(w)) || /^(?:the )?(?:us|usa|u s|nation|national|united states|america)/i.test(t) && placeBlob.includes("united states");
    else if (p.concept === "measure") ok = !v || words(v).concat(words(t)).some((w) => measureBlob.includes(w) || filterBlob.includes(w) || (/^homicid/.test(w) && /murder/.test(measureBlob)) || (/^(?:sexual|rapes?)/.test(w) && /rape/.test(measureBlob)));
    else if (p.concept === "period") { const ys = (t.match(/\b(?:19|20)\d{2}\b/g) || []).map(Number); ok = m.period ? (!ys.length || ys.some((y) => years.length && y >= years[0] && y <= years[years.length - 1])) : false; }
    else if (p.concept === "filter" || p.concept === "threshold") ok = (m.filters || []).length > 0;
    else if (p.concept === "grain" || p.concept === "breakdown") ok = (m.groupings || []).length > 0 || !!m.period;
    else if (p.concept === "statistic" || p.concept === "rank") ok = !!(m.statistic || m.rank);
    if (!ok) out.push(`${t} (${p.concept})`);
  }
  return out;
}
let plain = {};
const label = (rule, note) => `${plain[rule] || "(no plain-words label)"}${note ? " - " + note : ""} [${rule}]`;
const info = rows.map((r) => {
  const e = r.explain || { read: [], rules: [], dropped: [], caught: [], ignored: [] }, o = outcome(r), l = q.get(r.id) || {};
  const flags = [];
  plain = e.plain || {};
  if (!r.explain) flags.push("no explain record (retried after a crash)");
  else if (!(e.read || []).length) flags.push("no reading (reply made before the reader)");
  // Collapse repeated entries (inner attempts repeat names); the deciding rule is the last one that matches the reply's outcome (reason text for declines), else the last traced.
  const path_ = []; for (const x of e.rules || []) if (!path_.includes(x)) path_.push(x);
  const rules = path_;
  const sameKind = (x) => o.kind === "clarify" ? /CLARIFY/.test(x) : o.kind === "decline" ? !/CLARIFY|\.ANSWER(_\d+)?$/.test(x) : /ANSWER/.test(x);
  const matching = rules.filter(sameKind);
  if (rules.length > 3 && matching.length !== 1) flags.push("deciding rule uncertain (" + (e.rules || []).length + " traced)");
  const delivered = ["srs", "historical", "current", "shr", "coverage", "route", "answer"].includes(o.kind);
  const m = o.text?.meaning;
  const understood = delivered && m ? `source ${m.source}; places ${(m.places || []).map((p) => p.name ?? p.label ?? JSON.stringify(p)).join("/") || "none"}; measures ${(m.measures || []).map((x) => x.name).join("/")}; period ${m.period?.from}..${m.period?.to}; filters ${(m.filters || []).length}; groupings ${(m.groupings || []).length}; statistic ${m.statistic}` : "";
  // Preferred: the rule registered to the reply object actually returned (decidedBy); the other rules are attempts that were tried and not used.
  const tried = e.decidedBy ? rules.filter((x) => x !== e.decidedBy) : [];
  if (e.decidedBy) { const ix = flags.findIndex((f) => f.startsWith("deciding rule uncertain")); if (ix >= 0) flags.splice(ix, 1); }
  else if (r.explain && rules.length) flags.push("deciding rule not registered (reply rebuilt or from an untagged site); last matching rule shown");
  if (e.decidedVia === "same wording") flags.push("deciding rule matched by the reply's wording (copy of a tagged reply)");
  const decidingRaw = e.decidedBy || (matching.length ? matching[matching.length - 1] : rules.length ? rules[rules.length - 1] : "");
  const final = decidingRaw ? label(decidingRaw) : "(no rule recorded: " + (r.explain ? "none traced" : "old row without the new record") + ")";
  const ignored = [...new Set(e.ignored || [])];
  // Words the reader filed as filler/context/other that carry a number or a cut word: a flag, not proof that anything was lost.
  // The engine records every filler/connector part itself (explain.filler); `condition` marks those carrying a number or restriction word.
  const filler = (e.filler || []).filter((f) => f.condition && !(e.dropped || []).some((d) => d.text === f.text)).map((f) => f.text);
  if (filler.length) flags.push("filed as filler, may carry meaning: " + filler.join(" | "));
  // Read-vs-used (delivered replies only): each understood part of a checkable kind is looked for in the reply's own meaning block. "not found" is a lead to check, not proof of a loss.
  const unused = delivered && m ? readNotUsed(e.read || [], m) : [];
  // Capitalized words the reader never understood (place names in a list, "Chicago.") that appear nowhere in the reply's meaning.
  if (delivered && m && l.question) {
    const blob = norm(JSON.stringify(m)), first = (l.question.match(/[A-Za-z]+/) || [""])[0].toLowerCase();
    const names = [...new Set(ignoredAll(e).flatMap((s) => s.split(/\s+/)).map((w) => w.replace(/[^A-Za-z.]/g, "").replace(/\.$/, "")).filter((w) => /^[A-Z][a-z]{2,}$/.test(w) && w.toLowerCase() !== first && !blob.includes(w.toLowerCase()) && !/^(?:Part|Can|How|Give|Show|Make|Highlight|Compare|Chart|Display)$/.test(w)))];
    if (names.length) unused.push(`capitalized words typed but not in the reply (${names.length}): ${names.slice(0, 12).join(" ")}${names.length > 12 ? " ..." : ""}`);
  }
  if (unused.length) flags.push("read but not found in the reply's meaning: " + unused.join(" | "));
  if (delivered && ignored.length) flags.push("delivered with words ignored: " + ignored.join(" "));
  return { r, e, o, l, final, sec: r.ms / 1000, path_: e.decidedBy && tried.length ? [...tried.map((x) => "tried: " + x), "decided: " + e.decidedBy] : path_, ignored, flags, understood, unused, delivered };
});

fs.writeFileSync(path.join(outDir, "explain-rows.csv"), "ï»¿" + ["id,kind,question,outcome,reason,seconds,final_rule,rule_path,words_read,words_ignored,words_dropped,words_caught_late,understood_if_delivered,flags,reply_says"].concat(info.map(({ r, e, o, l, final, sec, path_, ignored, flags, understood }) => [
  csv(r.id), csv(r.kind), csv(l.question), csv(o.kind), csv(o.reason), sec.toFixed(2), csv(final), csv(path_.join(" > ")),
  csv((e.read || []).filter((p) => p.state !== "not-interpreted" && p.concept !== "unrecognized").map((p) => `${p.text.trim()}=${p.concept}${p.value ? ":" + p.value : ""}`).join("; ")),
  csv(ignored.join(" ")), csv((e.dropped || []).map((d) => `${d.text.trim()} (${d.concept}) by ${d.by}`).join("; ")), csv((e.caught || []).join("; ")), csv(understood), csv(flags.join(" ; ")), csv(e.decidedNote || "")].join(","))).join("\n") + "\n");

const groups = new Map();
for (const x of info) { const k = `${x.o.kind}\t${x.final}`; (groups.get(k) || groups.set(k, []).get(k)).push(x); }
const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
let md = `# Explain run by cause (${info.length} questions)\n\nGrouped by outcome kind, then the named rule that chose the reply (the last rule traced). Seconds are per question.\n\n`;
for (const kind of [...new Set(["answer", "clarify", "decline", ...info.map((x) => x.o.kind)])]) {
  const gs = sorted.filter(([k]) => k.startsWith(kind + "\t")); if (!gs.length) continue;
  md += `## ${kind} (${gs.reduce((n, [, v]) => n + v.length, 0)})\n\n`;
  for (const [k, v] of gs) {
    md += `### ${k.split("\t")[1]}  (${v.length}; median ${med(v.map((x) => x.sec)).toFixed(2)} s, total ${v.reduce((n, x) => n + x.sec, 0).toFixed(0)} s)\n`;
    for (const x of v.slice(0, 3)) md += `- ${x.r.id}: ${x.l.question ?? "(no question)"}${x.e.ignored?.length ? "  [ignored: " + x.e.ignored.join(" ") + "]" : ""}\n`;
    md += "\n";
  }
}
fs.writeFileSync(path.join(outDir, "explain-by-cause.md"), md);

// Delivered replies that left words ignored or read parts unused, sorted by the reply path (the rule that chose the reply).
{
  const g = new Map();
  for (const x of info.filter((i) => i.delivered && (i.ignored.length || i.unused.length))) (g.get(x.final) || g.set(x.final, []).get(x.final)).push(x);
  const sg = [...g.entries()].sort((a, b) => b[1].length - a[1].length);
  let t = `# Delivered replies with ignored words or unused readings (${[...g.values()].reduce((n, v) => n + v.length, 0)} questions, ${g.size} reply paths)\n\nSorted by the rule that chose the reply. "ignored" = words nobody used. "unused" = understood parts not found in the reply's meaning (partial check: place, measure, period, filter, grouping, statistic); a lead to check, not proof.\n\n`;
  for (const [k, v] of sg) { t += `## ${k}  (${v.length})\n`; for (const x of v) t += `- ${x.r.id}: ${x.l.question ?? ""}${x.ignored.length ? "  [ignored: " + x.ignored.join(" ") + "]" : ""}${x.unused.length ? "  [unused: " + x.unused.join(" | ") + "]" : ""}\n`; t += "\n"; }
  fs.writeFileSync(path.join(outDir, "explain-delivered-ignored.md"), t);
}

const secs = info.map((x) => x.sec).sort((a, b) => a - b), tot = secs.reduce((a, b) => a + b, 0), top = Math.ceil(secs.length * 0.05);
fs.writeFileSync(path.join(outDir, "explain-timing.txt"), `rows ${info.length}\ntotal seconds ${tot.toFixed(0)} (${(tot / 3600).toFixed(2)} h)\nmedian ${med(secs).toFixed(2)} s\np95 ${secs[Math.floor(secs.length * 0.95)]?.toFixed(2)} s\nmax ${secs[secs.length - 1]?.toFixed(2)} s\nshare of time in slowest 5% (${top} rows) ${(100 * secs.slice(-top).reduce((a, b) => a + b, 0) / tot).toFixed(1)}%\nerror/unparsed rows ${info.filter((x) => x.o.kind === "error" || x.o.kind === "unparsed").length}\nrows with no rule traced ${info.filter((x) => /^\(no rule recorded/.test(x.final)).length}\n`);

let idt = "";
const byId = new Map(rows.map((r) => [r.id, r]));
if (baseFile) {
  const base = fs.readFileSync(baseFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // The runner scripts default the data roots to C:/runner paths; a reply that echoes the root differs from the laptop's by that string only.
  // A row counts as "identical after root swap" only if swapping the runner roots for the laptop's gives the baseline sha exactly.
  const swaps = [["C:/runner/engine-pkg-1207/nibrs-release/canonical", "C:/Users/jeffm/nibrs-model/work/buildhost/test6-20261031/release/canonical"], ["C:/runner/data/crimeindex-20261101-ct", "C:/Users/jeffm/crimeindex-build/crimeindex-20261101-ct"], ["C:/runner/engine-pkg-1207/shr-20261111-1", "C:/Users/jeffm/Documents/Codex/cda-redesign-sources/shr-20261111-1"]];
  const sha = (s) => require("crypto").createHash("sha256").update(s).digest("hex");
  const swap = (s) => swaps.reduce((t, [a, b]) => t.split(a).join(b).split(a.replace(/\//g, "\\\\")).join(b.replace(/\//g, "\\\\")), s);
  const exact = [], viaSwap = [], diff = [];
  for (const b of base) { const r = byId.get(b.id); if (!r) diff.push(["MISSING", b.id]); else if (r.sha === b.sha) exact.push(b.id); else if (sha(swap(r.out)) === b.sha) viaSwap.push(b.id); else diff.push(["DIFF", b.id]); }
  idt += `FREEZE13 2,925 baseline vs explain run, byte compare of each reply (sha256): baseline rows ${base.length}, identical ${exact.length}, identical after data-root swap only ${viaSwap.length}, different or missing ${diff.length}\n${diff.slice(0, 50).map((d) => d.join(" ")).join("\n")}\n`;
}
if (fullFile) {
  const parse = (s) => { const out = []; let row = [], f = "", inq = false; for (let i = 0; i < s.length; i++) { const c = s[i]; if (inq) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else inq = false; } else f += c; } else if (c === '"') inq = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); out.push(row); row = []; f = ""; } else if (c !== "\r") f += c; } if (f || row.length) { row.push(f); out.push(row); } return out; };
  const t = parse(fs.readFileSync(fullFile, "utf8").replace(/^ï»¿/, "")), h = t[0], ix = (n) => h.indexOf(n);
  let n = 0, kindDiff = [], textDiff = [], missing = [];
  for (const c of t.slice(1)) {
    const id = c[ix("id")]; if (!id) continue; n++;
    const r = byId.get(id); if (!r) { missing.push(id); continue; }
    const o = outcome(r), exp = c[ix("outcome")], txt = c[ix("answer_text")];
    if (exp && o.kind !== exp) kindDiff.push(id); else if (txt && !String(r.out).includes(JSON.stringify(txt).slice(1, -1))) textDiff.push(id);
  }
  idt += `\nFREEZE13 1,344 csv vs explain run (outcome kind, then answer_text contained in the reply; weaker than the sha proof because the csv has no sha): csv rows ${n}, outcome differs ${kindDiff.length}, text differs ${textDiff.length}, missing ${missing.length}\n${[...kindDiff.map((i) => "KIND " + i), ...textDiff.map((i) => "TEXT " + i), ...missing.map((i) => "MISSING " + i)].slice(0, 80).join("\n")}\n`;
}
fs.writeFileSync(path.join(outDir, "explain-identity.txt"), idt || "no baseline files given\n");
console.log("wrote to", outDir);

