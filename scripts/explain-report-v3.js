// Explain-run report v2 (report-only, reads files). node explain-report-v2.js <rows.jsonl> <labels.json> <bucketed.json> <rulings.md> <outdir>
const fs = require("fs"), path = require("path");
const [rowsFile, labelsFile, bucketFile, rulingsFile, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const rows = fs.readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const raw = JSON.parse(fs.readFileSync(labelsFile, "utf8")); const labels = Array.isArray(raw) ? raw : raw.labels;
const L = new Map(labels.map((l) => [l.id, l]));
const bucket = new Map(JSON.parse(fs.readFileSync(bucketFile, "utf8")).map((b) => [b.id, b]));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const csv = (v) => '"' + String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ") + '"';
const parse = (r) => { try { return JSON.parse(r.out); } catch { return null; } };
const rk = (r) => { const o = parse(r); if (!o) return "error"; return o.kind === "decline" ? "declined" : o.kind === "clarify" ? "asked back" : "delivered"; };
const KINDS = ["delivered", "asked back", "declined"];

// ---- rulings that override a label (explicit ids only, from rulings-consolidated-1206-DRAFT.md Part 1) ----
const R = { decline: ["5cf415cf41", "5cf41a03e9", "92c5692cc3", "ct-26d647092c", "1ef4d4410f", "shr-53b3acf8bd", "shr-9db916a324", "shr-9a8fa4bc0a", "shr-d9da1b0970"],
  answer: ["a6a05a9e47", "5b1fb22493", "18256b0f89", "5e21cfbc08", "ct-08fbef88bd", "nibrs-cdc9d30d29", "nibrs-cc6769f8d6", "hist-a02cdb1065", "ct-33fb833fb8", "ct-33fb87de8b", "nibrs-456e604d69", "nibrs-551f0d121a"] };
// hist-4a839db456 (answer list vs decline in the group list), nibrs-996a1eb4c7, shr-9dfb0351d1 are listed two ways in the file: not applied.
const override = new Map(); const ovMatched = [];
for (const [exp, ids] of Object.entries(R)) for (const x of ids) { const hit = labels.filter((l) => l.id === x || l.id === "QL-" + x || l.id.endsWith("-" + x) || l.id.endsWith(x)); for (const l of hit) { override.set(l.id, exp); ovMatched.push(`${l.id} -> ${exp}`); } }
const expOf = (id) => L.get(id)?.expected?.outcome ?? "?";
const wantKind = { answer: "delivered", clarify: "asked back", decline: "declined" };

const info = rows.map((r) => {
  const e = r.explain || { read: [], rules: [], ignored: [], filler: [] }, o = parse(r), l = L.get(r.id) || {};
  const b = bucket.get(r.id);
  return { r, e, o, l, k: rk(r), exp: expOf(r.id), sec: r.ms / 1000, rule: e.decidedBy || null, plain: (e.plain || {})[e.decidedBy] || "", bucket: b ? b.bucket : "", q: l.question || "" };
});
const ruleLabel = (x) => x.rule ? `${x.plain || "(no plain-words label)"} [${x.rule}]` : "(no deciding rule recorded: reply rebuilt or from an untagged site)";

let md = "";
// ===== 1. Label vs reply kind table =====
const tab = {}; for (const x of info) { (tab[x.exp] ||= {}); tab[x.exp][x.k] = (tab[x.exp][x.k] || 0) + 1; }
let t1 = `# Explain run v2: reply kind vs label (${info.length} questions)\n\n**READ THIS FIRST: the "label" column below is the label's expected outcome (answer / clarify / decline / exclude) compared with the KIND of the reply only (delivered / asked back / declined). It does NOT say whether any figure is right.**\n\nLabels file used: ${path.basename(labelsFile)} (the run's labels-4379.json, SHA 979569E8 = current frozen file). Joined by id.\n\n## Label expected outcome x reply kind (reproduces Fable's join)\n\n| label says | delivered | asked back | declined |\n|---|---|---|---|\n` + ["answer", "clarify", "decline", "exclude"].map((k) => `| ${k} | ${tab[k]?.delivered || 0} | ${tab[k]?.["asked back"] || 0} | ${tab[k]?.declined || 0} |`).join("\n") + "\n\n";

// ===== 2. By cause (deciding rule), null group separate =====
const groups = new Map();
for (const x of info) { const k = x.rule ?? "\u0000null"; (groups.get(k) || groups.set(k, []).get(k)).push(x); }
const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
const nullGroup = groups.get("\u0000null") || [];
let t2 = `# Explain run v2 by cause: rows grouped by deciding rule (explain.decidedBy)\n\nGroup = the named rule registered to the reply that was actually returned (decidedBy), not the last rule traced. Rows with no decidedBy are their own group at the end (${nullGroup.length}). Seconds are per question at 4 GB / 4 threads.\n\nColumns: label-says answer/clarify/decline/exclude counts split by reply kind. REPLY KIND ONLY, NOT FIGURES.\n\n`;
const gline = (v) => { const c = {}; for (const x of v) { const key = `${x.exp}>${x.k}`; c[key] = (c[key] || 0) + 1; } return Object.entries(c).sort().map(([k, n]) => `${k} ${n}`).join("; "); };
const emit = ([k, v]) => {
  const x0 = v[0]; const kinds = {}; for (const x of v) kinds[x.k] = (kinds[x.k] || 0) + 1;
  let s = `### ${k === "\u0000null" ? "(no deciding rule recorded)" : ruleLabel(x0)}  (${v.length}; median ${med(v.map((x) => x.sec)).toFixed(2)} s, total ${v.reduce((n, x) => n + x.sec, 0).toFixed(0)} s)\n- reply kinds: ${Object.entries(kinds).map(([a, b]) => `${a} ${b}`).join(", ")}\n- label vs reply kind: ${gline(v)}\n`;
  const bk = {}; for (const x of v) if (x.bucket) bk[x.bucket] = (bk[x.bucket] || 0) + 1;
  if (Object.keys(bk).length) s += `- earlier verdict (FREEZE13 bucketed file, ${Object.values(bk).reduce((a, b) => a + b, 0)} of these ids): ${Object.entries(bk).map(([a, b]) => `${a} ${b}`).join(", ")}\n`;
  for (const x of v.slice(0, 3)) s += `- ${x.r.id}: ${x.q}\n`;
  return s + "\n";
};
for (const kind of KINDS) {
  const gs = sorted.filter(([k, v]) => k !== "\u0000null" && v[0].k === kind);
  const n = gs.reduce((a, [, v]) => a + v.length, 0);
  t2 += `## Rules whose first row ${kind} (${n} rows, ${gs.length} rules)\n\n`; for (const g of gs) t2 += emit(g);
}
t2 += `## Null deciding rule: own group (${nullGroup.length} rows)\n\n`;
for (const x of nullGroup) t2 += `- ${x.r.id} (${x.k}; label says ${x.exp}): ${x.q}\n`;
t2 += "\n(Group heads sort by reply kind of the first row; a rule that mixes kinds shows every kind on its reply-kinds line.)\n\n## Mixed-kind rules\n\n";
for (const [k, v] of sorted) if (k !== "\u0000null" && new Set(v.map((x) => x.k)).size > 1) t2 += `- ${ruleLabel(v[0])}: ${Object.entries(v.reduce((c, x) => (c[x.k] = (c[x.k] || 0) + 1, c), {})).map(([a, b]) => a + " " + b).join(", ")}\n`;
// decidedBy vs report-line check for PLAINREADEREXPLANATION_3
const pr3 = groups.get("fromLedger.REASON_DYNAMIC.PLAINREADEREXPLANATION_3") || [];
t2 += `\n## Count check\n\nfromLedger.REASON_DYNAMIC.PLAINREADEREXPLANATION_3: decidedBy count ${pr3.length} (v1 report said 76 because it counted by last rule traced, not decidedBy).\n`;
fs.writeFileSync(path.join(outDir, "explain-by-cause-v3.md"), t2);

// ===== 3. Mismatch list =====
const mm = info.filter((x) => x.exp === "answer" && x.k !== "delivered");
const mg = new Map(); for (const x of mm) { const k = x.rule ?? "\u0000null"; (mg.get(k) || mg.set(k, []).get(k)).push(x); }
const ms = [...mg.entries()].sort((a, b) => b[1].length - a[1].length);
let cum = 0, eight = 0, t3 = `# Label says answer, reply was not delivered: ${mm.length} questions (asked back ${mm.filter((x) => x.k === "asked back").length}, declined ${mm.filter((x) => x.k === "declined").length})\n\nREPLY KIND vs LABEL ONLY, not figures. Grouped by deciding rule. Each group: count, seconds, the carried-over verdict, and whether a Jeff ruling (rulings-consolidated-1206-DRAFT.md, Part 1 explicit id lists) changes the label.\n\n`;
const top8 = ms.slice(0, 8).reduce((n, [, v]) => n + v.length, 0);
t3 += `Top rule: ${ruleLabel(ms[0][1][0])} = ${ms[0][1].length} questions, ${ms[0][1].reduce((n, x) => n + x.sec, 0).toFixed(0)} s. Eight rules cover ${top8} of ${mm.length} (${(100 * top8 / mm.length).toFixed(1)}%).\n\n`;
for (const [k, v] of ms) {
  t3 += `## ${k === "\u0000null" ? "(no deciding rule recorded)" : ruleLabel(v[0])}  (${v.length}; ${v.reduce((n, x) => n + x.sec, 0).toFixed(0)} s)\n`;
  const bk = {}; for (const x of v) { const b = x.bucket || "not in the 2,925"; bk[b] = (bk[b] || 0) + 1; }
  t3 += `- earlier verdict: ${Object.entries(bk).map(([a, b]) => `${a} ${b}`).join(", ")}\n`;
  const ov = v.filter((x) => override.has(x.r.id)); if (ov.length) t3 += `- Jeff ruling overrides the label for ${ov.length}: ${ov.map((x) => x.r.id + " -> " + override.get(x.r.id)).join(", ")}\n`;
  for (const x of v) t3 += `  - ${x.r.id} [${x.k}; ${x.bucket || "no verdict"}]: ${x.q}\n`;
  t3 += "\n";
}
fs.writeFileSync(path.join(outDir, "explain-label-mismatch-v3.md"), t3);

// ruling overrides + verdict summary
const ovTab = {}; for (const [id, exp] of override) { const x = info.find((i) => i.r.id === id); if (x) { const key = `${x.exp} -> ${exp}: reply ${x.k}`; ovTab[key] = (ovTab[key] || 0) + 1; } }
const bsum = {}; for (const x of info) if (x.bucket) { const key = `${x.bucket} | label ${x.exp} | reply ${x.k}`; bsum[key] = (bsum[key] || 0) + 1; }
{ const ans = info.filter((x) => x.exp === "answer"), nov = ans.filter((x) => !x.bucket);
  t1 += `## Coverage of the verdicts\n\n${ans.length} rows are labeled answer; the carried verdict file covers ${ans.length - nov.length} of them (it holds ${info.filter((x) => x.bucket).length} ids in all). The ${nov.length} labeled-answer rows with no verdict: ${nov.filter((x) => x.k === "delivered").length} delivered (${[...new Set(nov.filter((x) => x.k === "delivered").map((x) => x.o?.kind))].join("/")}) and ${nov.filter((x) => x.k === "declined").length} declined${nov.filter((x) => x.k === "asked back").length ? " and " + nov.filter((x) => x.k === "asked back").length + " asked back" : ""}. Declines: ${nov.filter((x) => x.k !== "delivered").map((x) => x.r.id).join(", ")}.\n\n`; }
t1 += `## Carried-over verdicts for the 2,925 byte-identical replies\n\nSource: C:\\Users\\jeffm\\nibrsai-review\\verification\\engine2-FREEZE13-1207-2925-bucketed.json (bucket per id). ${info.filter((x) => x.bucket).length} of ${info.length} rows have one. Counts by bucket x label x reply kind:\n\n` + Object.entries(bsum).sort().map(([k, n]) => `- ${k}: ${n}`).join("\n") + "\n\n";
t1 += `## Jeff rulings that override a label\n\nSource: C:\\Users\\jeffm\\nibrsai-review\\verification\\rulings-consolidated-1206-DRAFT.md (DRAFT built 12-06, Part 1). Only explicit id lists were applied (${override.size} labels matched): ${ovMatched.join(", ")}.\nEffect on reply kind: ${Object.entries(ovTab).map(([a, b]) => `${a} ${b}`).join("; ")}.\nNOT applied: the groups the file names without listing ids (55 bare-place ids, 36 fragment ids, the 323-id engine group list A/B/C, the peer-comparison and campus/below-agency/earlier-question/demographic groups) because the file gives no id list; and hist-4a839db456, nibrs-996a1eb4c7, shr-9dfb0351d1, which the file lists two different ways. The label column in the table above is the frozen label, un-overridden.\n`;
fs.writeFileSync(path.join(outDir, "explain-label-vs-reply-v3.md"), t1);

// ===== 4. Ignored-word leads =====
const toks = (s) => (String(s).toLowerCase().match(/[a-z0-9'][a-z0-9'.\-]*/g) || []);
const deliv = info.filter((x) => x.k === "delivered" && (x.e.ignored || []).length);
const real = [], dropped73 = [];
for (const x of deliv) {
  const readWords = new Set((x.e.read || []).filter((p) => p.state !== "not-interpreted" && p.concept !== "unrecognized").flatMap((p) => toks(p.text)));
  const ign = [...new Set(x.e.ignored)];
  const mb = JSON.stringify(x.o?.meaning || {}).toLowerCase();
  const left = ign.filter((w) => !toks(w).every((t) => readWords.has(t) || mb.includes(t)));
  if (left.length) real.push({ x, left }); else dropped73.push(x);
}
const g4 = new Map(); for (const a of real) { const k = a.x.rule ?? "\u0000null"; (g4.get(k) || g4.set(k, []).get(k)).push(a); }
let t4 = `# Delivered replies with ignored words: leads, not proof (${real.length} kept of ${deliv.length}; ${dropped73.length} dropped)\n\nA row is dropped when every ignored word also appears in a part the reader did read, or in the reply's own meaning block (the word was used after all). Tested on this run: no ignored word appears in any read part (0 of 541 by whole token or substring), so the drops come only from the reply's meaning block; the Coordinator's 73 could not be reproduced. Remaining rows are leads to check: an ignored word may be filler. Nothing here says a figure is wrong.\n\n`;
for (const [k, v] of [...g4.entries()].sort((a, b) => b[1].length - a[1].length)) { t4 += `## ${k === "\u0000null" ? "(no deciding rule)" : ruleLabel(v[0].x)}  (${v.length})\n`; for (const a of v) t4 += `- ${a.x.r.id}: ${a.x.q}  [ignored: ${a.left.join(" ")}]\n`; t4 += "\n"; }
t4 += `## Dropped (${dropped73.length}): ignored words also read elsewhere\n` + dropped73.map((x) => `- ${x.r.id}: ${[...new Set(x.e.ignored)].join(" ")}`).join("\n") + "\n";
fs.writeFileSync(path.join(outDir, "explain-ignored-leads-v3.md"), t4);

// ===== 5. noReading delivered =====
const nr = info.filter((x) => x.k === "delivered" && x.e.noReading);
const what = (x) => { const m = x.o?.meaning; if (!m) return x.e.decidedNote || x.o?.kind || "?"; return `${x.o.kind}: places ${(m.places || []).map((p) => p.name ?? p.label ?? "").join("/") || "none"}; measures ${(m.measures || []).map((a) => a.name).join("/") || "none"}; period ${m.period?.from ?? "?"}..${m.period?.to ?? "?"}`; };
let t5 = `# Delivered answers with no reading (explain.noReading true): ${nr.length}\n\nThe reply was made before the reader ran (no reading recorded). Each line: what was answered, from the reply's own meaning block.\n\n`;
const g5 = new Map(); for (const x of nr) { const k = x.rule ?? "\u0000null"; (g5.get(k) || g5.set(k, []).get(k)).push(x); }
for (const [k, v] of [...g5.entries()].sort((a, b) => b[1].length - a[1].length)) { t5 += `## ${k === "\u0000null" ? "(no deciding rule)" : ruleLabel(v[0])}  (${v.length})\n`; for (const x of v) t5 += `- ${x.r.id} [label ${x.exp}; ${x.bucket || "no verdict"}]: ${x.q}  => ${what(x)}\n`; t5 += "\n"; }
fs.writeFileSync(path.join(outDir, "explain-no-reading-v3.md"), t5);

// ===== 6. Timing =====
const secs = info.map((x) => x.sec).sort((a, b) => a - b), tot = secs.reduce((a, b) => a + b, 0), top = Math.ceil(secs.length * 0.05);
const slow = info.filter((x) => x.k !== "delivered" && x.sec > 30).sort((a, b) => b.sec - a.sec);
let t6 = `Timing (explain run on the runner at 4 GB DuckDB memory / 4 threads; QL-ct-6d5fbf724a was re-run at 24 GB / 8 threads and is in the totals as merged)\nrows ${info.length}\ntotal seconds ${tot.toFixed(0)} (${(tot / 3600).toFixed(2)} h)\nmedian ${med(secs).toFixed(2)} s\np95 ${secs[Math.floor(secs.length * 0.95)].toFixed(2)} s\nmax ${secs[secs.length - 1].toFixed(2)} s\nshare of time in slowest 5% (${top} rows) ${(100 * secs.slice(-top).reduce((a, b) => a + b, 0) / tot).toFixed(1)}%\n\nAsked-back or declined replies that took over 30 s: ${slow.length}, total ${slow.reduce((n, x) => n + x.sec, 0).toFixed(0)} s\n` + slow.map((x) => `${x.sec.toFixed(1)} s  ${x.r.id}  ${x.k}  ${ruleLabel(x)}  :: ${x.q.slice(0, 110)}`).join("\n") + "\n";
fs.writeFileSync(path.join(outDir, "explain-timing-v3.txt"), t6);

// ===== 7. One line per delivered answer =====
{
  const dv = info.filter((x) => x.k === "delivered");
  const usedOf = (x) => {
    const rd = (x.e.read || []).filter((p) => ["recognized", "applied"].includes(p.state) && ["place", "measure", "period"].includes(p.concept));
    const f = (c) => rd.filter((p) => p.concept === c).map((p) => `${p.text.trim()}${p.value && p.value !== p.text.trim() ? "=" + p.value : ""}`).join(" + ") || "-";
    if (x.e.noReading) { const m = x.o?.meaning || {}; return `no reading; from reply meaning: places ${(m.places || []).map((p) => p.name ?? p.label ?? "").join(" + ") || "-"} / measure ${(m.measures || []).map((a) => a.name).join(" + ") || "-"} / period ${m.period ? (m.period.from ?? "?") + ".." + (m.period.to ?? "?") : "-"}`; }
    return `places ${f("place")} / measure ${f("measure")} / period ${f("period")}`;
  };
  let t7 = `# What part of each question was used: one line per delivered answer (${dv.length})\n\nFormat: id | question | used (as read: places / measure / period) | not used (ignored words) | deciding rule | ms | label | carried verdict.\nBuilt from the run rows only (no new run). "Used" lists only the place, measure and period parts the reader recognized; other read parts (filters, grain, statistic) are not shown. For rows with no reading the used text comes from the reply's meaning block. "not used" is the engine's ignored-word list, a lead, not proof. Label and verdict compare reply kind only, not figures.\n\n`;
  t7 += dv.map((x) => `${x.r.id} | ${x.q.replace(/\s+/g, " ")} | used: ${usedOf(x)} | not used: ${[...new Set(x.e.ignored || [])].join(" ") || "-"} | ${x.rule ?? "(no deciding rule)"} | ${x.r.ms} ms | label ${x.exp} | ${x.bucket || "no verdict"}`).join("\n") + "\n";
  fs.writeFileSync(path.join(outDir, "explain-delivered-used-v3.txt"), t7);
}
// ===== README =====
fs.writeFileSync(path.join(outDir, "README.txt"), `Explain run report (v3 files), plain words
Run: 4,379 questions through the engine in explain mode. Replies are unchanged by explain mode. No engine change, no commit.

What each file answers
- explain-label-vs-reply-v3.md: how often the reply kind (answered / asked back / declined) matches what the frozen label expected, which questions have an earlier verdict, and which Jeff rulings override a label.
- explain-by-cause-v3.md: which engine rule chose each reply, with counts, seconds, label match and earlier verdict per rule. Four declines have no rule recorded and are listed on their own.
- explain-label-mismatch-v3.md: the ${mm.length} questions the label says should be answered but the engine asked back or declined, grouped by rule.
- explain-delivered-used-v3.txt: one line per delivered answer (${info.filter((x) => x.k === "delivered").length}): the question, the place / measure / period the reader used, the words it ignored, the rule, time, label and verdict.
- explain-ignored-leads-v3.md: delivered answers where the engine ignored some words (${real.length} leads). Leads to check, not proof of a wrong answer.
- explain-no-reading-v3.md: ${nr.length} delivered answers made before the question was read, and what each answered.
- explain-timing-v3.txt: seconds per question, and the ${slow.length} asked-back or declined replies that took over 30 seconds.

What is NOT measured
- Figures. Everything here compares reply KIND (and the words the engine read), never whether a number is right.
- Earlier verdicts exist for ${info.filter((x) => x.bucket).length} of ${info.length} questions; of those, ${info.filter((x) => x.bucket === "unverified").length} are marked unverified. The ${info.filter((x) => x.exp === "answer" && !x.bucket).length} labeled-answer rows with no verdict are listed in explain-label-vs-reply-v3.md.
- Jeff's rulings: only the ${override.size} labels whose ids are listed in the rulings file are applied. Groups named without id lists (bare places, fragments, the 323-id list and others) and three ids listed two ways are not applied, so labels there are the frozen labels.
- The ignored-word list is not a measure of lost meaning: an ignored word may be filler.

Timing caveat
Seconds were measured on the runner at 4 GB database memory and 4 threads, not production settings. One row (QL-ct-6d5fbf724a) was re-run at 24 GB / 8 threads and is in the totals as merged. Expect production to differ.

Labels: labels-4379.json, SHA 979569E8 (current frozen file).
`);
console.log(JSON.stringify({ table: tab, mismatches: mm.length, mmAsked: mm.filter((x) => x.k === "asked back").length, top: [ms[0][0], ms[0][1].length, +ms[0][1].reduce((n, x) => n + x.sec, 0).toFixed(0)], second: [ms[1][0], ms[1][1].length, +ms[1][1].reduce((n, x) => n + x.sec, 0).toFixed(0)], top8, ignoredDelivered: deliv.length, kept: real.length, dropped: dropped73.length, noReading: nr.length, slow: slow.length, slowestId: slow[0]?.r.id, slowestSec: slow[0]?.sec, nullGroup: nullGroup.map((x) => x.r.id), pr3: pr3.length, overrides: override.size, verdictRows: info.filter((x) => x.bucket).length }, null, 1));

