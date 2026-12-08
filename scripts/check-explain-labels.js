// Fails (exit 1) when any rule name registered in lib/nibrs-shadow has a function with no plain-words label in explain-labels.ts.
// Also writes the inventory of every named rule site (name, file, line) to the path given as the first argument, when one is given.
// Usage: node scripts/check-explain-labels.js [inventory.json]
const fs = require("fs"), path = require("path");
const dir = path.join(__dirname, "..", "lib", "nibrs-shadow");
const labels = fs.readFileSync(path.join(dir, "explain-labels.ts"), "utf8");
const block = /FUNCTION_LABELS[^{]*\{([\s\S]*?)\n\};/.exec(labels)[1];
const known = new Set([...block.matchAll(/^\s*(?:"([^"]+)"|([A-Za-z0-9_]+)):/gm)].map((m) => m[1] || m[2]));
const sites = [];
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts") && !/^explain/.test(n))) {
  fs.readFileSync(path.join(dir, f), "utf8").split("\n").forEach((ln, i) => {
    for (const m of ln.matchAll(/(?:explainTag|explainTrace|declineNamed)\(\s*"([^"]+)"|declineWhy\(\s*"([^"]+)"/g)) sites.push({ name: m[1] || m[2], file: f, line: i + 1 });
  });
}
// Sibling-file declines go through a closure in answer.ts; each call must carry its own site tag ("<file>.S<n>") as the last argument.
const SIBLINGS = ["clearance-current", "clearance-places", "clearance-share", "places-answer", "state-multi", "state-set", "state-sum"];
const untagged = [], siteTags = [];
for (const f of SIBLINGS) {
  const src = fs.readFileSync(path.join(dir, f + ".ts"), "utf8");
  src.split("\n").forEach((ln, i) => {
    if (/^\s*(export )?type /.test(ln)) return;
    for (const m of ln.matchAll(/(?<![A-Za-z0-9_.])decline\(/g)) {
      // the tag is the last string literal argument; it is on this line or the next two when the call wraps
      const rest = [ln.slice(m.index), src.split("\n")[i + 1] || "", src.split("\n")[i + 2] || ""].join(" ");
      const tag = new RegExp(`"(${f}\\.S\\d+)"\\)`).exec(rest);
      if (!tag) untagged.push(`${f}.ts:${i + 1}`); else siteTags.push({ name: tag[1], file: f + ".ts", line: i + 1, says: (/^decline\((?:`([^`]*)`|"([^"]*)")/.exec(ln.slice(m.index)) || []).slice(1).find(Boolean) || "(see source)" });
    }
  });
}
const fnOf =(name) => { const n = name.replace(/^answer:/, ""); const i = n.indexOf("."); const head = i < 0 ? n : n.slice(0, i); return head.includes(":") ? head.slice(head.indexOf(":") + 1) : head; };
const missing = [...new Set(sites.filter((s) => !known.has(fnOf(s.name))).map((s) => fnOf(s.name)))];
const used = new Set(sites.map((s) => fnOf(s.name)));
const stale = [...known].filter((k) => !used.has(k));
console.log(`${sites.length} named sites, ${new Set(sites.map((s) => s.name)).size} distinct names, ${used.size} functions, ${known.size} labels`);
if (stale.length) console.log("labels with no site (harmless): " + stale.join(", "));
console.log(`${siteTags.length} sibling-file decline sites tagged, ${untagged.length} untagged`);
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify([...sites.map((s) => ({ ...s, where: fnOf(s.name) })), ...siteTags.map((s) => ({ ...s, where: s.name.split(".")[0] }))], null, 1));
if (untagged.length) { console.error("UNNAMED decline sites (no site tag): " + untagged.join(", ")); process.exit(1); }
if (missing.length) { console.error("MISSING plain-words label for: " + missing.join(", ")); process.exit(1); }
console.log("OK: every rule name has a plain-words label");
