/**
 * Stage times for one question, for the scorecard's progress rows (never for the outcome, its bucket or its digest).
 *
 * The gate engine reads a question without a model: it resolves the places, plans and runs SQL, and writes the answer, all in
 * one process. This module only counts what passes through it: place resolution (seconds), the database (seconds and the
 * number of queries, cache hits counted apart), and the model (calls and seconds, which stay 0 where no model is called).
 * With nothing started it records nothing, so the website and the engine service are unchanged.
 */
type Stages = { placeMs: number; dbMs: number; dbQueries: number; cacheHits: number; modelMs: number; modelCalls: number };
const zero = (): Stages => ({ placeMs: 0, dbMs: 0, dbQueries: 0, cacheHits: 0, modelMs: 0, modelCalls: 0 });
let cur: Stages | null = null;

/** Start counting for one question (the scorecard calls this beside startReaderClock). */
export function startStages(): void { cur = zero(); }
/** Stop counting and return the totals, or null when nothing was started. */
export function endStages(): Stages | null { const s = cur; cur = null; return s; }
/** Run `fn`, adding its time to the place-resolution total (nested calls count once, at the outermost). */
let placeDepth = 0;
export function timePlace<T>(fn: () => T): T {
  if (!cur || placeDepth > 0) return fn();
  placeDepth++;
  const t = performance.now();
  try { return fn(); } finally { placeDepth--; if (cur) cur.placeMs += performance.now() - t; }
}
/** One SQL run in the database (not a cache hit). */
export function noteQuery(ms: number): void { if (cur) { cur.dbMs += ms; cur.dbQueries++; } }
/** One query answered from the scorecard's --sql-cache (near-zero database time, so counted apart). */
export function noteCacheHit(): void { if (cur) cur.cacheHits++; }
/** One model call and its time (none in the gate engine today). */
export function noteModelCall(ms: number): void { if (cur) { cur.modelMs += ms; cur.modelCalls++; } }
