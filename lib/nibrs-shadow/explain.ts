/**
 * Explain mode (Jeff via Coordinator 2026-12-07, scope (c) only). A side channel: it records what the engine read, which named rule
 * chose the reply, and which words nobody used. It never changes a reply; nothing here is read back by the answering code.
 */
import { plainRule } from "./explain-labels";
export interface ExplainPart { text: string; concept: string; value: string | null; state: string; rule: string | null; clause: number }
export interface ExplainRecord {
  /** What the reader understood: each part with its concept, value and the reader rule that produced it. */
  read: ExplainPart[];
  /** Reply-stage rules that fired, in order, by name. The last one chose the reply. */
  rules: string[];
  /** Parts a reply-stage rule removed or replaced, with the rule's name. */
  dropped: { text: string; concept: string; value: string | null; by: string }[];
  /** Words a reply-stage pattern caught that the reader had left unread. */
  caught: string[];
  /** The rule registered to the reply object that was returned; null when the reply was rebuilt or came from no tagged site. */
  decidedBy?: string | null;
  /** What the returned reply says in its own words (a decline's reason and sentence, what a question asked, the kind of answer). */
  decidedNote?: string;
  /** How decidedBy was found: "identity" (the very object returned) or "same wording" (a copy matched by kind, reason and words); null when none. */
  decidedVia?: string | null;
}
let rec: ExplainRecord = fresh();
function fresh(): ExplainRecord { return { read: [], rules: [], dropped: [], caught: [] }; }
let typed = "";
export function explainReset(question = ""): void { regionRead = null; rec = fresh(); made = []; uncovered = []; filler = []; typed = question; }
export function explainTrace(rule: string): void { if (rec.rules[rec.rules.length - 1] !== rule) rec.rules.push(rule); }
/** Each outcome object is registered with the rule that built it, so the rule that chose the reply is the one registered to the object actually returned (not just the last rule traced). */
const madeBy = new WeakMap<object, string>();
/** Outcomes registered during the current question, in order, so a copy of one (`{ ...outcome, rewrite }`) can still be matched to its rule by wording. */
let made: { o: Record<string, unknown>; rule: string }[] = [];
export function explainTag<T>(rule: string, outcome: T): T {
  explainTrace(rule);
  if (outcome && typeof outcome === "object") { madeBy.set(outcome as object, rule); made.push({ o: outcome as Record<string, unknown>, rule }); }
  return outcome;
}
/** Called once at the outermost return: remembers the rule behind the returned object. When the object was copied after tagging (a follow-up adds a `rewrite` field), the rule whose reply has the same kind, reason and words is used and `decidedVia` says so; otherwise null. `shown` is the reply as the user sees it (after the final-wording pass), used only for the note. */
export function explainDecide(outcome: unknown, shown?: unknown): void {
  let r = outcome && typeof outcome === "object" ? madeBy.get(outcome as object) : undefined;
  rec.decidedVia = r ? "identity" : null;
  if (!r && outcome && typeof outcome === "object") {
    const x = outcome as Record<string, unknown>;
    for (let i = made.length - 1; i >= 0; i--) {
      const m = made[i].o;
      if (m.kind === x.kind && m.reason === x.reason && m.explanation === x.explanation && String(m.about ?? "") === String(x.about ?? "")) { r = made[i].rule; rec.decidedVia = "same wording"; break; }
    }
  }
  rec.decidedBy = r ?? null;
  // The reply's own wording says what that rule did, in the plain words the user would see.
  const o = (shown && typeof shown === "object" ? shown : outcome && typeof outcome === "object" ? outcome : {}) as Record<string, unknown>;
  const text = o.kind === "decline" ? [o.reason, o.explanation] : o.kind === "clarify" ? ["asked: " + String(o.about ?? "")] : [o.kind];
  rec.decidedNote = text.filter((t) => typeof t === "string" && t).join(": ");
}
type PartLike ={ text: string; concept: string; value?: string | null; state: string; rule?: string | null; clause: number; span?: [number, number] };
const asPart = (p: PartLike): ExplainPart => ({ text: p.text, concept: p.concept, value: p.value ?? null, state: p.state, rule: p.rule ?? null, clause: p.clause });
let uncovered: string[] = [];
/** Words the reader filed as filler or a connector (state "context"): they count for nothing in the reply. `condition` is set when the words carry a number or a restriction word ("excluding 2021"), the ones that could have changed the answer. */
export interface ExplainFiller { text: string; concept: string; rule: string | null; condition: boolean }
let filler: ExplainFiller[] = [];
const CONDITION_WORDS = /\d|\b(?:excluding|exclude|except|excepting|without|not|no|other than|apart from|besides|minus|only|before|after|under|over|more than|less than|at least|at most|between|from|until|through|during|among|per)\b/i;
function noteFiller(parts: readonly PartLike[]): void {
  filler = parts
    .filter((p) => p.state === "context" && !["punctuation", "opener"].includes(p.concept) && p.text.trim() && !/^(?:in|of|the|a|an|and|for|to|on|at|by)$/i.test(p.text.trim()))
    .map((p) => ({ text: p.text.trim(), concept: p.concept, rule: p.rule ?? null, condition: CONDITION_WORDS.test(p.text) }));
}
/** The ledger the first reading produced is the one reported; later reads (continuations, button picks) add only rules. */
export function explainNoteLedger(parts: readonly PartLike[], readerQ?: string): void {
  if (rec.read.length) return;
  rec.read = parts.map(asPart);
  noteFiller(parts);
  const question = typed || readerQ;
  if (question === undefined) return;
  // The reader's text may differ from what was typed (words cut before reading); spans are the reader's, so when they differ the
  // typed words are matched against the parts' own text instead of positions.
  if (typed && typed !== readerQ) {
    const read = parts.filter((p) => p.state !== "not-interpreted" && p.concept !== "unrecognized").map((p) => p.text.toLowerCase()).join(" ");
    uncovered = (typed.match(/[A-Za-z0-9'][A-Za-z0-9'.\-]*/g) ?? []).map((w) => w.replace(/[.\-]+$/, "")).filter((w) => w && !read.includes(w.toLowerCase()));
    return;
  }
  // Words of the question that no understood part covers (neither read nor listed as unread: the reader never saw them as anything).
  const covered = new Array<boolean>(question.length).fill(false);
  for (const p of parts) if (p.span && p.state !== "not-interpreted" && p.concept !== "unrecognized") for (let i = p.span[0]; i < Math.min(p.span[1], question.length); i++) covered[i] = true;
  uncovered = [];
  const re = /[A-Za-z0-9'][A-Za-z0-9'.\-]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(question))) { if (!covered.slice(m.index, m.index + m[0].length).some(Boolean)) uncovered.push(m[0]); }
}
export function explainDropped(parts: readonly PartLike[], by: string): void { for (const p of parts) if (!rec.dropped.some((d) => d.text === p.text && d.concept === p.concept && d.by === by)) rec.dropped.push({ text: p.text, concept: p.concept, value: p.value ?? null, by }); }
/** A reply path that accepts the reader's unrecognized words because the whole text matches its own word list (staffing, population, agency list) used those words: record them as caught so they are not reported as ignored. Call only when the path returns a reply. */
export function explainUsedUnread(parts: readonly PartLike[]): void { for (const p of parts) if (p.clause === 0 && (p.concept === "unrecognized" || p.state === "not-interpreted") && p.text.trim()) explainCaught(p.text.trim()); }
/** A Census region typed ("the northeast US") is rewritten to "in the United States" before reading and the states are filled in later: record the typed words so the record shows a region, not the nation. */
let regionRead: { from: string; code: string } | null = null;
export function explainRegion(from: string, code: string): void { regionRead = { from, code }; explainCaught(from); }
export function explainCaught(text: string): void { if (!rec.caught.includes(text)) rec.caught.push(text); }
export function explainSnapshot(): ExplainRecord & { ignored: string[]; filler: ExplainFiller[]; plain: Record<string, string>; noReading: boolean } {
  const caught = new Set(rec.caught.flatMap((c) => [c.trim().toLowerCase(), ...(c.toLowerCase().match(/[a-z0-9'][a-z0-9'.\-]*/g) ?? [])]));
  const ignored = rec.read.filter((p) => (p.state === "not-interpreted" || p.concept === "unrecognized") && !caught.has(p.text.trim().toLowerCase())).map((p) => p.text.trim()).filter(Boolean).concat(uncovered.filter((w) => !caught.has(w.toLowerCase())));
  // A phrase listed as ignored already covers its own words: the words alone are dropped.
  const phrases = [...new Set(ignored)];
  const lowerPhrases = phrases.map((s) => s.toLowerCase());
  const ignoredOut = phrases.filter((w, i) => !/\s/.test(w) ? !lowerPhrases.some((o, j) => j !== i && /\s/.test(o) && new RegExp("(?:^|[^a-z0-9'])" + w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:$|[^a-z0-9'])").test(o)) : true);
  const plain: Record<string, string> = Object.fromEntries([...rec.rules, ...(rec.decidedBy ? [rec.decidedBy] : [])].map((r) => [r, plainRule(r) ?? "(no plain-words label)"]));
  // A rule whose reason is chosen at run time is named by the reply's own words.
  if (rec.decidedBy && /\.REASON_DYNAMIC/.test(rec.decidedBy) && rec.decidedNote) plain[rec.decidedBy] = (plainRule(rec.decidedBy) ?? "").replace(/reason chosen at run time$/, "") + rec.decidedNote;
  const REGION_NAMES: Record<string, string> = { noe: "the Northeast", mdw: "the Midwest", sth: "the South", wst: "the West" };
  const readOut = regionRead ? rec.read.map((p) => p.concept === "place" && p.value === "national" ? { ...p, text: regionRead!.from, value: "region:" + (REGION_NAMES[regionRead!.code] ?? regionRead!.code) } : p) : [...rec.read];
  return { read: readOut, rules: [...rec.rules], dropped: [...rec.dropped], caught: [...rec.caught], decidedBy: rec.decidedBy ?? null, decidedVia: rec.decidedVia ?? null, decidedNote: rec.decidedNote ?? "", ignored: ignoredOut, filler: filler.map((f) => ({ ...f })),
    noReading: rec.read.length === 0, plain };
}
