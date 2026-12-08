/**
 * Plan -> DuckDB compiler, v0 (engine phase 1, step 2): agency-level plan forms, compiled to one SQL statement over
 * nibrs-model's canonical parquet tables (read-only). Everything outside v0 is refused with its reason; nothing is
 * approximated.
 *
 * v0 covers:
 *   - one agency (ORI). States and the nation need status evidence across their agencies (D6) and come later;
 *   - an absolute period (resolve.ts gives it), or a set of years grouped by year ("in 2019 and 2024": each year's
 *     months only), with incident-date time basis, or arrest date for arrests (P50);
 *   - groupings: at most one time grouping (time.month or time.year), plus attribute groupings (`absent: "show"`: every
 *     category that occurs in the place and period is shown in every period row):
 *       - the counted entity's own columns (victim, offender or arrestee race, sex, ethnicity; offense location type);
 *       - age, in the plan's bins (P30: NN, NB and BB are under one year, in the bin holding 1; 99 is "over 98", a
 *         number; 00 is "Unknown"; blank is not recorded);
 *       - multi-valued (`multiValue: "each_value"`, required exactly for these): the weapons of an offense, the
 *         relationships of a victim, and the sexes of the incident's offenders for a crime (P49; offender 00, none
 *         known, is "unknown_offender"). A unit counts once under each value, so the answer carries the fixed
 *         statement `categories_overlap`; at most one grouping from another table;
 *   - one measure: offense segments (with their occurrence key) or incidents with given offense codes, victims connected
 *     to person offenses, carjacking offenses or incidents, offender segments of incidents with the codes (P44), or
 *     arrestee segments by arrest offense (P46: each arrest once, statement `arrests_counted_once`). Group B offenses
 *     are not offense segments and are refused;
 *   - statistics: `count`, and `share` of that count within the time grouping (each period's own total of the measure);
 *   - filters, each an existence:
 *       - over property at incident scope (`attribution: "incident_level_only"`), with `in` conditions on loss type and
 *         description, all on one property segment. The answer then carries the fixed statement `property_not_attributed`;
 *       - over the weapons of the counted offense, or of the offense connecting a counted victim (P31);
 *       - over a counted victim's relationships to its offenders (P36);
 *   - no transforms; cohort all_reporting.
 * A unit is placed in time by its incident date (the incident month), an arrest by its arrest date. Every data year
 * from the period's first year on is scanned, because an incident can arrive in a later year's file; for arrests every
 * built year, because an arrest sits in its incident's file.
 *
 * Status (D6), per month, from the agency-month status of the month's own data year (an arrest's: its arrest month):
 *   - REPORTED_CRIMES: the count; a category or measure with no units there is a known 0, VALUE (P51, Jeff 2026-10-29:
 *     "if the reporting shows crimes for that agency that month but a filter comes up empty then it should be 0");
 *   - REPORTED_ZERO: 0;
 *   - a share whose denominator is 0 is UNAVAILABLE;
 *   - UNKNOWN: blank;
 *   - rows counted under a month whose status is not REPORTED_CRIMES (an incident from a later year's file, say)
 *     contradict that status: EVIDENCE_CONFLICT, and a result holding one must be refused (`CompiledQuery.refuseOn`).
 * A year or a total is known only when every month in it is; it is REPORTED_ZERO only when every month is. A share is computed from its own month's units, never
 * from the cells shown.
 *
 * Measure definitions are an executable draft for the canonical tables, until the shared semantic layer (nibrs-model
 * D7/D8) lands; they are in `unitsSql` below.
 */
import { cubeFromEnv, cubeOffenseUnits, cubeUnits, cubeWeaponUnits, shadowSql, type CubeConfig } from "./cube";
import { BIG_LIST, oriRows } from "./ori-rows";
import { FAMILIES, GROUP_B, MEASURE_CODES, PERSON_CODES } from "../nibrs-question-types";
import cubeMeasures from "./cube-measures.json";
import type { NibrsPlan } from "./plan";
import { ATTRIBUTE_TABLE, type AttributeRow } from "./attribute-table";
import { clearanceDims, peopleFacts, type AnswerStatement } from "./result";
import type { ResolvedPeriod } from "./resolve";
import { headerStates, postalStateSql } from "./state-codes";

export type CompiledQuery = {
  sql: string;
  /** Output columns in order: the period key (when grouped by time), each attribute grouping, then per statistic its value and status. */
  columns: string[];
  scanYears: number[];
  /** Statuses that make the whole result unusable: the caller refuses it. */
  refuseOn: string[];
  /** The fixed answer statements this result requires (result.ts). */
  statements: AnswerStatement[];
};
export type CompileResult = { kind: "query"; query: CompiledQuery } | { kind: "unsupported"; reason: string };

/**
 * Canonical table location: `<root>/<table>/data_year=<y>/data.parquet`. `agencies` (increment 4): compile the plan's
 * measure for each of these ORIs as a monthly grid (columns ori, period, count, status), whatever the plan's geography
 * names (several agencies, combined, or a state's agencies). Totals, combined sums, rates and rankings are rolled from
 * the grid (lib/nibrs-plan/transforms.ts), so each agency-month keeps its own status (D6).
 */
export type CompileTarget = { root: string; builtYears: number[]; /** P297: only the weapon table reads victims by weapon (any mention); everywhere else it is declined (P166). */ victimWeapons?: boolean; /** Data years an arrest question also reads (Jeff 2026-11-23: an arrest is counted in the year of its arrest date, and the year before holds late-reported ones); defaults to builtYears. */ arrestYears?: number[]; /** Probe only (scripts/gen-cube-measure-checks.ts): lets every measure reach a cube so the generator can see which forms would. Never set in production. */ cubeAllMeasures?: boolean; agencies?: string[]; /** The cube to read counts from (tests); otherwise NIBRS_CUBE and NIBRS_CUBE_ROOT decide. */ cube?: CubeConfig | null };

const CARJACK_VEHICLES = ["03", "05", "24", "28", "37"];
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const list = (xs: string[]) => xs.map(q).join(", ");
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

type Entity = "victim" | "offense" | "incident" | "offender" | "arrestee" | "group_b_arrest";
type Read = (table: string) => string;
/**
 * Joins. A segment reaches its incident's other segments by the incident's keys alone. `key_occurrence` is NOT an
 * incident key: the canonical build numbers lines that share one segment's sequence (or code) within an incident, per
 * segment family (nibrs-model BUILD-RULES T1), so it joins only a parent segment to its own child rows (an offense to
 * its weapons; a victim to its connected offenses and offender relationships), never one family to another.
 */
const sameIncident = (x: string, y: string) => `${x}.data_year = ${y}.data_year AND ${x}.ori = ${y}.ori AND ${x}.incident_num = ${y}.incident_num`;
const sameVictim = (x: string, y: string) => `${sameIncident(x, y)} AND ${x}.victim_seq = ${y}.victim_seq AND ${x}.key_occurrence = ${y}.key_occurrence`;
const sameOffense = (x: string, y: string) => `${sameIncident(x, y)} AND ${x}.offense_code = ${y}.offense_code AND ${x}.key_occurrence = ${y}.key_occurrence`;

/**
 * A grouping v0 can read: the column (an expression over the units query's aliases: o, v, f, a), and for a dimension on
 * another table the LEFT JOIN that brings it (a unit with no such row falls in the not-recorded category, NULL).
 * `multi` marks a dimension with several values per unit; `age` one read in bins.
 */
type Groupable = { col: string; join?: (read: Read) => string; multi?: true; age?: true; binned?: (bins: { label: string; from: number; to: number }[]) => string };
const own = (col: string): Groupable => ({ col });
const age = (a: string): Groupable => ({ col: `${a}.age`, age: true });
/**
 * P86 (coordinator 2026-11-02: one Unknown row, last): a person's sex, race or ethnicity left blank is counted with the
 * code recorded as unknown ('U', "Unknown"), here in SQL, so a unit with both counts once in it.
 */
const unknownAs = (col: string) => `CASE WHEN ${col} IS NULL OR trim(${col}) = '' THEN 'U' ELSE ${col} END`;
/**
 * P49: a crime by an attribute of its incident's offenders (sex, race, ethnicity, age). Each crime counts once under
 * each category present. An offender 00 (no offender identified), a blank, or no offender record is Unknown (P86:
 * one Unknown row, merged here so a crime counts once in it).
 */
const offenderAttr = (a: string, attr: "sex" | "race" | "ethnicity" | "age"): Groupable => {
  const unknown = (x: string) => `CASE WHEN f2.offender_seq = '00' THEN ${attr === "age" ? "'Unknown'" : "'U'"} ELSE ${x} END`;
  return { col: unknown(unknownAs(`f2.${attr}`)), multi: true, join: (read) => `LEFT JOIN ${read("offender")} f2 ON ${sameIncident("f2", a)}`,
    ...(attr === "age" ? { age: true as const, binned: (bins: { label: string; from: number; to: number }[]) => unknown(ageBins("f2.age", bins)) } : {}) };
};
/**
 * P65 (named pairing only): a victim by an attribute of the offenders its relationship segments link to it. A victim
 * with no relationship segment is "no_relationship", apart from a linked offender whose attribute is unknown.
 */
const pairAttr = (attr: "sex" | "race" | "ethnicity" | "age"): Groupable => {
  const none = (x: string) => `CASE WHEN r.data_year IS NULL THEN 'no_relationship' ELSE ${x} END`;
  return { col: none(unknownAs(`f3.${attr}`)), multi: true,
    join: (read) => `LEFT JOIN ${read("victim_offender")} r ON ${sameVictim("r", "v")} LEFT JOIN ${read("offender")} f3 ON ${sameIncident("f3", "r")} AND f3.offender_seq = r.offender_number`,
    ...(attr === "age" ? { age: true as const, binned: (bins: { label: string; from: number; to: number }[]) => none(ageBins("f3.age", bins)) } : {}) };
};
const OFFENDER_ATTRS = ["sex", "race", "ethnicity", "age"] as const;
const offenderGroupings = (a: string) => Object.fromEntries(OFFENDER_ATTRS.map((x) => [`offender.${x}`, offenderAttr(a, x)]));
/**
 * P64, P67: an incident's clearance as of the file, read from its own data year: any arrestee row (C, N or M, P68)
 * makes it cleared by arrest; otherwise an exceptional clearance A-E; otherwise not cleared. Every unit of the incident
 * takes that status (P66). `ca` and `ic` are the joined incident facts.
 */
const typeOf = (arrested: string, exceptional: string) =>
  `CASE WHEN ${arrested} THEN 'arrest' WHEN ${exceptional} IN ('A', 'B', 'C', 'D', 'E') THEN ${exceptional} ELSE 'none' END`;
/** Each clearance dimension from the incident's type (arrest, A-E, none). */
const clearanceCols = (type: string): Record<string, string> => ({
  "offense.clearance_type": type,
  "offense.clearance_method": `CASE ${type} WHEN 'arrest' THEN 'arrest' WHEN 'none' THEN 'none' ELSE 'exceptional' END`,
  "offense.clearance_status": `CASE ${type} WHEN 'none' THEN 'none' ELSE 'cleared' END`,
});
const CLEARANCE_COL = clearanceCols(typeOf("ca.data_year IS NOT NULL", "ic.cleared_exceptionally"));
const clearanceJoin = (a: string) => (read: Read) =>
  `LEFT JOIN ${read("incident")} ic ON ${sameIncident("ic", a)} LEFT JOIN (SELECT DISTINCT data_year, ori, incident_num FROM ${read("arrestee")}) ca ON ${sameIncident("ca", a)}`;
const clearance = (a: string): Record<string, Groupable> =>
  Object.fromEntries(Object.entries(CLEARANCE_COL).map(([d, col]) => [d, { col, join: clearanceJoin(a) }]));
/** The same status as a condition on a unit's own incident (a clearance filter: "cleared by arrest", "uncleared"). */
function clearanceCond(read: Read, a: string, dimension: string, values: string[]): string {
  // Correlated subqueries only (DuckDB has no correlated outer join): the same rule as the grouping's joins.
  const type = typeOf(`EXISTS (SELECT 1 FROM ${read("arrestee")} a4 WHERE ${sameIncident("a4", a)})`,
    `(SELECT max(i4.cleared_exceptionally) FROM ${read("incident")} i4 WHERE ${sameIncident("i4", a)})`);
  return `(${clearanceCols(type)[dimension]}) IN (${list(values)})`;
}
/**
 * Time of day (Jeff 2026-11-15): the incident's hour (two characters, '00' to '23') in the plan's bins: morning 6 to 11,
 * afternoon 12 to 17, evening 18 to 23, night 0 to 5. An hour that is not a number is Unknown.
 */
const hourGroup = (a: string): Groupable => ({ col: "ih.incident_hour", age: true,
  join: (read) => `LEFT JOIN ${read("incident")} ih ON ${sameIncident("ih", a)}`,
  binned: (bins) => `CASE ${bins.map((b) => `WHEN TRY_CAST(ih.incident_hour AS INTEGER) BETWEEN ${b.from} AND ${b.to} THEN ${q(b.label)}`).join(" ")} ELSE 'Unknown' END` });
/**
 * The grouping table, built from the attribute table (attribute-table.ts: data, one row per unit and dimension) with one builder per kind. Held byte-identical to the hand-written
 * table it replaced by scripts/test-groupable-table.ts (general query model, step 1: no behaviour change).
 */
function groupableOf(r: AttributeRow): Groupable {
  const c = r.column ?? "";
  switch (r.kind) {
    case "own": return r.age ? age(r.alias) : own(r.unknown ? unknownAs(`${r.alias}.${c}`) : `${r.alias}.${c}`);
    case "hour": return hourGroup(r.alias);
    case "offenders": return offenderAttr(r.alias, c as (typeof OFFENDER_ATTRS)[number]);
    case "paired": return pairAttr(c as (typeof OFFENDER_ATTRS)[number]);
    case "linked": {
      const ca = r.childAlias ?? "", table = r.table ?? "";
      return { col: `${ca}.${c}`, multi: true, join: (read) => `LEFT JOIN ${read(table)} ${ca} ON ${r.keys === "victim" ? sameVictim(ca, r.alias) : r.keys === "victim_offense" ? `${sameIncident(ca, "vo")} AND ${ca}.offense_code = vo.connected_offense` : sameOffense(ca, r.alias)}` };
    }
    case "clearance": return { col: CLEARANCE_COL[r.dimension], join: clearanceJoin(r.alias) };
    case "self": {
      // P44 and the segment convention (Trap C): an offender record with sequence 00 (no offender information) is counted as one offender, whatever its blank fields hold; its attributes
      // are Unknown (P86: one Unknown row).
      const seq00 = (x: string) => `CASE WHEN f.offender_seq = '00' THEN ${c === "age" ? "'Unknown'" : "'U'"} ELSE ${x} END`;
      return c === "age" ? { col: "f.age", age: true as const, binned: (bins: { label: string; from: number; to: number }[]) => seq00(ageBins("f.age", bins)) } : own(seq00(unknownAs(`f.${c}`)));
    }
  }
}
export const GROUPABLE: Record<Entity, Record<string, Groupable>> = (() => {
  const out: Record<Entity, Record<string, Groupable>> = { victim: {}, offense: {}, incident: {}, offender: {}, arrestee: {}, group_b_arrest: {} };
  for (const r of ATTRIBUTE_TABLE) out[r.unit][r.dimension] = groupableOf(r);
  return out;
})();

/**
 * Age in bins (P30): infants in the bin holding 1, 01-99 as numbers; "00" (an age recorded as unknown) and a blank (no
 * age recorded) are one "Unknown" category (P86), merged here so a crime with offenders of both counts once in it.
 */
function ageBins(col: string, bins: { label: string; from: number; to: number }[]): string {
  const infant = bins.find((b) => b.from <= 1 && 1 <= b.to)?.label;
  const n = `TRY_CAST(${col} AS INTEGER)`;
  return `CASE WHEN ${col} IS NULL OR trim(${col}) = '' OR ${col} = '00' THEN 'Unknown'
      WHEN ${col} IN ('NN', 'NB', 'BB') THEN ${infant ? q(infant) : "'Outside the groups'"}
      ${bins.map((b) => `WHEN ${n} BETWEEN ${b.from} AND ${b.to} THEN ${q(b.label)}`).join(" ")} ELSE 'Outside the groups' END`;
}

/** Weapon codes as the reader writes them: two characters (any automatic flag), or three (that code, automatic). */
function weaponIn(w: string, values: string[]): string {
  const two = values.filter((v) => v.length === 2), three = values.filter((v) => v.length === 3);
  const conds = [...(two.length ? [`${w}.weapon IN (${list(two)})`] : []), ...(three.length ? [`${w}.weapon || ${w}.weapon_automatic IN (${list(three)})`] : [])];
  return `(${conds.join(" OR ") || "FALSE"})`;
}
/** Property conditions v0 can apply: dimension -> property column. */
const PROPERTY_COLUMNS: Record<string, string> = { "property.loss_type": "loss_type", "property.description": "property_description" };

type Units = { sql: string; entity: Entity };
/**
 * The units of one measure: one row per counted unit and category, with its key, ORI, month (YYYYMM) and grouping
 * columns. `joins` bring groupings from other tables; `incidentFilter` adds the conditions on the counted unit (its
 * alias: o; v with its connecting victim_offense vo; f; a) and its incident.
 */
function unitsSql(measureId: string, unit: string, read: Read, groupCols: string[], joins: string, incidentFilter: (alias: string) => string,
  parts: { rest: (alias: string) => string; own: (alias: string) => string } = { rest: incidentFilter, own: () => "" }, propertyVictimsByAge = false): Units | { error: string } {
  const extra = groupCols.map((c, i) => `, ${c} AS g${i}`).join("");
  if (measureId === "offenses.carjacking") {
    // D18: robbery-based, so counted by offense: the 120 segments of carjacking incidents (on 20261028-test5 the same
    // number as the incidents in every agency-month; the compile gate checks it).
    if (unit !== "offense") return { error: `offenses.carjacking is counted by offense, not ${unit}` };
    return { entity: "offense", sql: `SELECT DISTINCT o.data_year, o.ori, o.incident_num, o.offense_code || ':' || o.key_occurrence AS sub, substr(o.incident_date, 1, 6) AS ym${extra}
      FROM ${read("offense")} o ${joins}
      WHERE o.offense_code = '120' AND EXISTS (
        SELECT 1 FROM ${read("property")} p
        WHERE p.data_year = o.data_year AND p.ori = o.ori AND p.incident_num = o.incident_num
          AND p.loss_type = '7' AND p.property_description IN (${list(CARJACK_VEHICLES)}))${incidentFilter("o")}` };
  }
  if (measureId === "victims.carjacking") {
    // The victims of the carjacking offenses (the 120 victim links of incidents with a stolen vehicle), each once; used when a victim attribute (age) is asked.
    if (unit !== "victim") return { error: `victims.carjacking is counted by victim, not ${unit}` };
    return { entity: "victim", sql: `SELECT DISTINCT v.data_year, v.ori, v.incident_num, v.victim_seq || ':' || v.key_occurrence AS sub, substr(v.incident_date, 1, 6) AS ym${extra}
      FROM ${read("victim")} v JOIN ${read("victim_offense")} vo
        ON vo.data_year = v.data_year AND vo.ori = v.ori AND vo.incident_num = v.incident_num
       AND vo.victim_seq = v.victim_seq AND vo.key_occurrence = v.key_occurrence ${joins}
      WHERE vo.connected_offense = '120'
        AND EXISTS (SELECT 1 FROM ${read("offense")} o9 WHERE ${sameIncident("o9", "v")} AND o9.offense_code = vo.connected_offense)
        AND EXISTS (SELECT 1 FROM ${read("property")} p
          WHERE p.data_year = v.data_year AND p.ori = v.ori AND p.incident_num = v.incident_num
            AND p.loss_type = '7' AND p.property_description IN (${list(CARJACK_VEHICLES)}))${incidentFilter("v")}` };
  }
  if (measureId === "incidents.carjacking") {
    if (unit !== "incident") return { error: `carjacking is counted by incident, not ${unit}` };
    return { entity: "incident", sql: `SELECT DISTINCT o.data_year, o.ori, o.incident_num, NULL AS sub, substr(o.incident_date, 1, 6) AS ym${extra}
      FROM ${read("offense")} o ${joins}
      WHERE o.offense_code = '120' AND EXISTS (
        SELECT 1 FROM ${read("property")} p
        WHERE p.data_year = o.data_year AND p.ori = o.ori AND p.incident_num = o.incident_num
          AND p.loss_type = '7' AND p.property_description IN (${list(CARJACK_VEHICLES)}))${incidentFilter("o")}` };
  }
  // Increment 6: every arrest on an incident (any arrest offense, Group B included), M left out (P68), by arrest date;
  // only through a condition on the incident (standalone Group B arrests have none and are not read).
  if (measureId === "arrests.all_crime") {
    if (unit !== "arrest") return { error: `"${measureId}" counts arrests` };
    const cond = incidentFilter("a");
    const groupA = `SELECT DISTINCT a.data_year, a.ori, a.incident_num, a.arrestee_seq || ':' || a.key_occurrence AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("arrestee")} a ${joins} WHERE coalesce(a.multiple_arrestee_indicator, '') <> 'M'${cond}`;
    // A condition on the incident: arrests through it (increment 6). A condition only on the arrestee ("juvenile
    // arrests") still counts every arrest, Group B included, with the condition on both (Codex 04.1).
    if (parts.rest("a")) return { entity: "arrestee", sql: groupA };
    // Increment 7: every arrest, with no incident condition: Group A arrestee segments (M left out, P68) and standalone
    // Group B arrests (the arrest transaction is the key; Group B has no multiple-arrestee indicator). A grouping reads
    // the arrestee's own columns, which both tables carry.
    if (joins.trim()) return { error: "v0 groups every arrest by the arrestee's own columns only" };
    return { entity: "arrestee", sql: `${groupA}
      UNION ALL
      SELECT DISTINCT a.data_year, a.ori, 'B:' || a.arrest_transaction_num AS incident_num, a.arrestee_seq || ':' || CAST(a.occurrence AS VARCHAR) AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("group_b_arrest")} a WHERE a.identical_to_line_no IS NULL${parts.own("a")}` };
  }
  // Gun arrests (rulings 34, 62): an arrestee armed with a firearm (weapon codes 11-15 in either weapon slot), whatever the arrest offense, Group A and Group B,
  // M left out (P68) and the FBI's identical Group B repeats left out. Not offense 520 (weapon law violations).
  if (measureId === "arrests.armed_firearm") {
    if (unit !== "arrest") return { error: `"${measureId}" counts arrests` };
    // The weapons live in the child tables arrestee_weapon (Group A) and group_b_arrest_weapon (Group B), one row per recorded weapon slot.
    const armedA = (a: string) => ` AND EXISTS (SELECT 1 FROM ${read("arrestee_weapon")} w WHERE w.data_year = ${a}.data_year AND w.ori = ${a}.ori AND w.incident_num = ${a}.incident_num AND w.arrestee_seq = ${a}.arrestee_seq AND w.key_occurrence = ${a}.key_occurrence AND w.arrestee_weapon IN (${list(FIREARM_WEAPONS)}))`;
    const armedB = (a: string) => ` AND EXISTS (SELECT 1 FROM ${read("group_b_arrest_weapon")} w WHERE w.data_year = ${a}.data_year AND w.ori = ${a}.ori AND w.arrest_transaction_num = ${a}.arrest_transaction_num AND w.arrestee_seq = ${a}.arrestee_seq AND w.occurrence = ${a}.occurrence AND w.arrestee_weapon IN (${list(FIREARM_WEAPONS)}))`;
    // An agency-year counts only with at least one Group A incident dated in that year (Runner 1's key rule, Coordinator 12-04): the gate applies to Group A and Group B rows alike, by arrest year.
    const gate = (a: string) => ` AND (${a}.ori, substr(${a}.arrest_date, 1, 4)) IN (SELECT DISTINCT gi.ori, substr(gi.incident_date, 1, 4) FROM ${read("incident")} gi)`;
    const cond = incidentFilter("a");
    // The FBI's multiple-arrestee rule (ruled 12-04, Runner 1's dedup): one row per arrestee and arrest offense, the earliest valid arrest date kept, the arrest year read from the kept row.
    // Group A: per data year, agencies with no header that year dropped (orphans), M left out. Group B: once across all years, no M rule.
    const validDate = (a: string) => `CASE WHEN try_strptime(${a}.arrest_date, '%Y%m%d') IS NOT NULL THEN 0 ELSE 1 END`;
    const firstBuilt = `(SELECT min(h0.data_year) FROM ${read("agency_year")} h0)`;
    const dedupA = `(SELECT * EXCLUDE (rn) FROM (SELECT x.*, row_number() OVER (PARTITION BY x.data_year, x.ori, x.incident_num, x.arrestee_seq, x.arrest_offense ORDER BY ${validDate("x")}, x.arrest_date, x.key_occurrence) AS rn
        FROM ${read("arrestee")} x WHERE x.data_year < ${firstBuilt} OR EXISTS (SELECT 1 FROM ${read("agency_year")} h WHERE h.ori = x.ori AND h.data_year = x.data_year)) WHERE rn = 1)`;
    const dedupB = `(SELECT * EXCLUDE (rn) FROM (SELECT x.*, row_number() OVER (PARTITION BY x.ori, x.arrest_transaction_num, x.arrestee_seq, x.arrest_offense ORDER BY ${validDate("x")}, x.arrest_date, x.data_year) AS rn
        FROM ${read("group_b_arrest")} x) WHERE rn = 1)`;
    const groupA = `SELECT DISTINCT a.data_year, a.ori, a.incident_num, a.arrestee_seq || ':' || a.key_occurrence || ':' || a.arrest_offense AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${dedupA} a ${joins} WHERE coalesce(a.multiple_arrestee_indicator, '') <> 'M'${armedA("a")}${gate("a")}${cond}`;
    if (parts.rest("a")) return { entity: "arrestee", sql: groupA };
    if (joins.trim()) return { error: "v0 groups gun arrests by the arrestee's own columns only" };
    return { entity: "arrestee", sql: `${groupA}
      UNION ALL
      SELECT DISTINCT a.data_year, a.ori, 'B:' || a.arrest_transaction_num AS incident_num, a.arrestee_seq || ':' || CAST(a.occurrence AS VARCHAR) || ':' || a.arrest_offense AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${dedupB} a WHERE TRUE${armedB("a")}${gate("a")}${parts.own("a")}` };
  }
  // Job AR6: arrests for a Group B offense (DUI, disorderly conduct, trespass ...) are standalone Group B arrest reports,
  // one per arrestee line, the FBI's identical repeats left out (as in every arrest, increment 7). They have no incident:
  // a condition on an incident, or a grouping beyond the arrestee's own columns, has nothing to apply to.
  const gb = measureId.match(/^group_b_arrests\.([a-z_]+)$/);
  if (gb) {
    const gbCodes = MEASURE_CODES[gb[1]] ?? [];
    if (!gbCodes.length || !gbCodes.every((c) => GROUP_B.has(c))) return { error: `"${measureId}" has no Group B offense codes` };
    if (unit !== "group_b_arrest" && unit !== "arrest") return { error: `"${measureId}" counts arrests` };
    if (joins.trim() || parts.rest("a").trim()) return { error: "Group B arrests have no incident report: only the arrestee's own sex, race, ethnicity and age apply" };
    // The arrest offense is recorded on Group A arrestee segments too (a Group A incident's arrestee charged with DUI): those arrests count with the standalone Group B ones
    // (Runner recount 11-26, QL-nibrs-8431458c95 / c80f231f81: Group A + Group B; the engine read Group B only and was 3 to 4 percent low in every cell). M left out (P68).
    return { entity: "group_b_arrest", sql: `SELECT DISTINCT a.data_year, a.ori, 'B:' || a.arrest_transaction_num AS incident_num, a.arrestee_seq || ':' || CAST(a.occurrence AS VARCHAR) AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("group_b_arrest")} a WHERE a.arrest_offense IN (${list(gbCodes)}) AND a.identical_to_line_no IS NULL${parts.own("a")}
      UNION ALL
      SELECT DISTINCT a.data_year, a.ori, a.incident_num, a.arrestee_seq || ':' || a.key_occurrence AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("arrestee")} a WHERE a.arrest_offense IN (${list(gbCodes)}) AND coalesce(a.multiple_arrestee_indicator, '') <> 'M'${parts.own("a")}` };
  }
  // Exactly <kind>.<measure>, with a measure whose codes are known.
  const m = measureId.match(/^(offenses|incidents|victims|offenders|arrests)\.([a-z_]+)$/);
  const codes = m ? MEASURE_CODES[m[2]] ?? EXTRA_CODES[m[2]] : undefined;
  if (!m || !codes) return { error: `measure "${measureId}" has no executable definition in v0` };
  if (codes.some((c) => GROUP_B.has(c))) return { error: `"${measureId}" is a Group B offense: Group B arrests are not offense segments` };
  // P82 defines domestic violence by victim only; its offenses, incidents and arrests (the unit asked) are not built yet, never answered as the crimes alone.
  if (m[2] === "domestic_violence" && m[1] === "offenders") return { error: `"${measureId}" has no executable definition in v0 (domestic violence is built by victim, incident, offense and arrest)` };
  const kind = m[1];
  if (kind === "offenses" && unit === "offense" && m[2] !== "domestic_violence") {
    // An offense segment's identity includes its occurrence key (a code repeated within an incident).
    return { entity: "offense", sql: `SELECT DISTINCT o.data_year, o.ori, o.incident_num, o.offense_code || ':' || o.key_occurrence AS sub, substr(o.incident_date, 1, 6) AS ym${extra}
      FROM ${read("offense")} o ${joins} WHERE o.offense_code IN (${list(codes)})${incidentFilter("o")}` };
  }
  // 3d: an incident that has a P82 domestic violence victim (the victims' membership), for the offenses and the arrests the unit asked names.
  // The incidents with a P82 victim, once, as a derived table joined on the incident key: a join lets DuckDB carry the agency and year conditions into it (the correlated EXISTS
  // it replaces was read over every year of every agency: 70 s for offenses and 320-410 s for arrests of ONE agency, the runner's timing).
  const dvJoin = (a: string) => `JOIN (SELECT DISTINCT dv.data_year, dv.ori, dv.incident_num FROM ${read("victim")} dv JOIN ${read("victim_offense")} dvo
        ON dvo.data_year = dv.data_year AND dvo.ori = dv.ori AND dvo.incident_num = dv.incident_num AND dvo.victim_seq = dv.victim_seq AND dvo.key_occurrence = dv.key_occurrence
      WHERE dvo.connected_offense IN (${list(codes)})
        AND EXISTS (SELECT 1 FROM ${read("offense")} o9 WHERE ${sameIncident("o9", "dv")} AND o9.offense_code = dvo.connected_offense)
        AND EXISTS (SELECT 1 FROM ${read("victim_offender")} r9 WHERE ${sameVictim("r9", "dv")} AND r9.offender_relationship IN (${list(DOMESTIC_RELATIONSHIPS)}))) dvq
      ON dvq.data_year = ${a}.data_year AND dvq.ori = ${a}.ori AND dvq.incident_num = ${a}.incident_num`;
  if (kind === "offenses" && unit === "offense" && m[2] === "domestic_violence")
    // Rulings 1 and 29: each offense connected to a victim whose relationship to an offender is a ruling-29 domestic one, counted once (every connected offense, not a fixed code list).
    return { entity: "offense", sql: `SELECT DISTINCT vo.data_year, vo.ori, vo.incident_num, vo.connected_offense || ':' || vo.key_occurrence AS sub, substr(v.incident_date, 1, 6) AS ym${extra}
      FROM ${read("victim")} v JOIN ${read("victim_offense")} vo
        ON vo.data_year = v.data_year AND vo.ori = v.ori AND vo.incident_num = v.incident_num AND vo.victim_seq = v.victim_seq AND vo.key_occurrence = v.key_occurrence ${joins}
      WHERE EXISTS (SELECT 1 FROM ${read("victim_offender")} r9 WHERE ${sameVictim("r9", "v")} AND r9.offender_relationship IN (${list(DV_RULING_29)}))${incidentFilter("v")}` };
  if (kind === "arrests" && (unit === "arrest" || unit === "arrestee") && m[2] === "domestic_violence")
    return { entity: "arrestee", sql: `SELECT DISTINCT a.data_year, a.ori, a.incident_num, a.arrestee_seq || ':' || a.key_occurrence AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("arrestee")} a ${dvJoin("a")} ${joins} WHERE coalesce(a.multiple_arrestee_indicator, '') <> 'M'${incidentFilter("a")}` };
  if (kind === "incidents" && unit === "incident" && m[2] === "domestic_violence") {
    // 3b: the distinct incidents with at least one P82 domestic violence victim (the victims' membership, each incident once).
    return { entity: "incident", sql: `SELECT DISTINCT o.data_year, o.ori, o.incident_num, NULL AS sub, substr(o.incident_date, 1, 6) AS ym${extra}
      FROM ${read("victim")} o JOIN ${read("victim_offense")} vo
        ON vo.data_year = o.data_year AND vo.ori = o.ori AND vo.incident_num = o.incident_num
       AND vo.victim_seq = o.victim_seq AND vo.key_occurrence = o.key_occurrence ${joins}
      WHERE vo.connected_offense IN (${list(codes)})
        AND EXISTS (SELECT 1 FROM ${read("offense")} o9 WHERE ${sameIncident("o9", "o")} AND o9.offense_code = vo.connected_offense)
        AND EXISTS (SELECT 1 FROM ${read("victim_offender")} r9 WHERE ${sameVictim("r9", "o")} AND r9.offender_relationship IN (${list(DOMESTIC_RELATIONSHIPS)}))${incidentFilter("o")}` };
  }
  if (kind === "incidents" && unit === "incident") {
    return { entity: "incident", sql: `SELECT DISTINCT o.data_year, o.ori, o.incident_num, NULL AS sub, substr(o.incident_date, 1, 6) AS ym${extra}
      FROM ${read("offense")} o ${joins} WHERE o.offense_code IN (${list(codes)})${incidentFilter("o")}` };
  }
  if (kind === "victims" && unit === "victim") {
    // Victims of crimes against property are counted only as the property crime by a victim's age (Jeff 2026-11-15; P120 for a named crime with a victim age); every other property victim count stays by offense (P11).
    if (!codes.every((c) => PERSON_CODES.has(c)) && m[2] !== "against_property" && !propertyVictimsByAge) return { error: `"${measureId}" counts victims of offenses that are not crimes against persons; not in v0` };
    return { entity: "victim", sql: `SELECT DISTINCT v.data_year, v.ori, v.incident_num, v.victim_seq || ':' || v.key_occurrence AS sub, substr(v.incident_date, 1, 6) AS ym${extra}
      FROM ${read("victim")} v JOIN ${read("victim_offense")} vo
        ON vo.data_year = v.data_year AND vo.ori = v.ori AND vo.incident_num = v.incident_num
       AND vo.victim_seq = v.victim_seq AND vo.key_occurrence = v.key_occurrence ${joins}
      WHERE vo.connected_offense IN (${list(codes)})${m[2] === "domestic_violence"
        // P82: the incident has an offense segment with the connected code, and any relationship pair of the victim, to any offender, is domestic.
        ? ` AND EXISTS (SELECT 1 FROM ${read("offense")} o9 WHERE ${sameIncident("o9", "v")} AND o9.offense_code = vo.connected_offense)
           AND EXISTS (SELECT 1 FROM ${read("victim_offender")} r9 WHERE ${sameVictim("r9", "v")} AND r9.offender_relationship IN (${list(DOMESTIC_RELATIONSHIPS)}))` : ""}${incidentFilter("v")}` };
  }
  if (kind === "offenders" && unit === "offender") {
    // P44: the offender segments of incidents with the codes, one per segment (segment 00, no offender known, as recorded).
    return { entity: "offender", sql: `SELECT DISTINCT f.data_year, f.ori, f.incident_num, f.offender_seq || ':' || f.key_occurrence AS sub, substr(f.incident_date, 1, 6) AS ym${extra}
      FROM ${read("offender")} f ${joins}
      WHERE EXISTS (SELECT 1 FROM ${read("offense")} o WHERE ${sameIncident("o", "f")} AND o.offense_code IN (${list(codes)}))${incidentFilter("f")}` };
  }
  if (kind === "arrests" && (unit === "arrest" || unit === "arrestee")) {
    // P46, P50: Group A arrestee segments by arrest offense, each once, placed by arrest date. P68 (DE44): a segment the
    // FBI marks M is the same apprehension reported on another incident, so it is not counted (C and N are).
    return { entity: "arrestee", sql: `SELECT DISTINCT a.data_year, a.ori, a.incident_num, a.arrestee_seq || ':' || a.key_occurrence AS sub, substr(a.arrest_date, 1, 6) AS ym${extra}
      FROM ${read("arrestee")} a ${joins} WHERE a.arrest_offense IN (${list(codes)}) AND coalesce(a.multiple_arrestee_indicator, '') <> 'M'${incidentFilter("a")}` };
  }
  return { error: `measure "${measureId}" counted by ${unit} has no executable definition in v0` };
}

const ENTITY_OF: Record<string, Entity> = { offenses: "offense", incidents: "incident", victims: "victim", offenders: "offender", arrests: "arrestee", group_b_arrests: "group_b_arrest" };
/** The alias of the counted unit's row in unitsSql. */
const UNIT_ALIAS: Record<Entity, string> = { offense: "o", incident: "o", victim: "v", offender: "f", arrestee: "a", group_b_arrest: "a" };
/**
 * Increment 7: a condition on a person's own attribute, on alias `x`: `in` a set of sex, race or ethnicity codes, or an
 * age `between` two years (P30: NN, NB and BB are under one year, in a range starting at 1 or below; "00" Unknown and a
 * blank age meet no range).
 */
function personCond(x: string, f: { dimension: string; op: string; values?: (string | number)[] }): string | null {
  const attr = f.dimension.split(".")[1];
  if (["sex", "race", "ethnicity"].includes(attr) && f.op === "in" && f.values?.length) return `${x}.${attr} IN (${list(f.values.map(String))})`;
  if (attr === "age" && f.op === "between" && f.values?.length === 2) {
    const [lo, hi] = f.values.map(Number);
    if (!(lo >= 0 && hi >= lo && hi <= 99)) return null;
    return `(${lo <= 1 ? `${x}.age IN ('NN', 'NB', 'BB') OR ` : ""}TRY_CAST(${x}.age AS INTEGER) BETWEEN ${Math.max(lo, 1)} AND ${hi})`;
  }
  return null;
}
/**
 * The measures a cube may serve: those whose definition in `unitsSql` is exactly the units of their offense codes (the measures of MEASURE_CODES, D19's two drug measures, and every
 * arrest: "all_crime"). The cube is keyed by code list, so a measure with an extra condition inside its own statement (carjacking's stolen vehicle, domestic violence's
 * relationship and incident rules) would be read as the plain group that shares its codes: a wrong count, not a slow one. A measure is added here only with its own cube check.
 */
// The list is a FILE (cube-measures.json, written by scripts/gen-cube-measure-checks.ts and kept in step with this router by scripts/test-cube-measure-guard.ts): a measure is on it only with
// the questions that prove a cube statement is built for it and that the runner compares against raw; every measure the vocabulary knows is on it or in the file's `raw` list with a reason.
const CUBE_APPROVED = new Set(Object.keys(cubeMeasures.approved));
export const cubeServesMeasure = (id: string): boolean => CUBE_APPROVED.has(id.split(".")[1] ?? "");
/** Every measure name the vocabulary knows (the codes of MEASURE_CODES and EXTRA_CODES, the special families and all_crime), for the guard test: each must be classified in cube-measures.json. */
export const knownMeasureNames = (): string[] => [...new Set([...Object.keys(MEASURE_CODES), ...Object.keys(EXTRA_CODES), ...FAMILIES, "all_crime", "armed_firearm"])].sort();
/** Measures the question vocabulary does not name yet (D19's drug crimes: 35A and 35B). */
const EXTRA_CODES: Record<string, string[]> = { drug_equipment: ["35B"], drug_crimes: ["35A", "35B"],
  // P82 (decided 2026-11-01): the crimes of domestic violence, counted by victim.
  domestic_violence: ["09A", "09B", "11A", "11B", "11C", "11D", "13A", "13B", "13C", "100", "36A", "36B", "64A", "64B"] };
/** P82 and D20: the relationships of domestic violence, intimate partner and family or household (the Model's correctness/slice_dv.py sets). */
/** NIBRS arrestee weapon codes for a firearm: handgun, firearm, rifle, shotgun, other firearm (the automatic flag is its own column). */
const FIREARM_WEAPONS = ["11", "12", "13", "14", "15"];
const DV_RULING_29 = ["SE", "CS", "XS", "BG", "PA", "CH", "SB", "OF", "SC", "SP", "GP", "GC", "IL", "SS"];
const DOMESTIC_RELATIONSHIPS = ["SE", "CS", "BG", "XS", "XR", "HR", "CH", "PA", "SB", "OF", "SC", "SP", "GP", "GC", "IL", "CF", "BE", "SS", "FP", "FC", "CO"];

/**
 * The agencies of a place and their populations (increment 4), from the canonical agency table's batch-header rows:
 * the FBI's agency population for each data year (P15, P59: the FBI carries the latest forward into the current year).
 * By ORIs, or a state's city agencies (FBI agency indicator 1). Columns: ori, data_year, population, city, state.
 */
export function agencyPopulationSql(root: string, who: { oris: string[] } | { state: string; city: true }, years: number[]): string {
  const where = "oris" in who ? `ori IN (${list(who.oris)})` : `u.state_abbr IN (${list(headerStates(who.state))}) AND u.agency_indicator = '1'`;
  // A year with a blank city takes the agency's latest named year.
  return `SELECT ori, u.data_year, u.population,
    coalesce(nullif(trim(u.city), ''), list_last(list_transform(list_filter(by_year, x -> trim(x.city) <> ''), x -> trim(x.city)))) AS city, ${postalStateSql("u.state_abbr")} AS state
    FROM read_parquet(${q(`${root}/agency/data.parquet`)}), unnest(by_year) AS t(u)
    WHERE ${where} AND u.data_year IN (${years.map(Number).join(", ")}) ORDER BY ori, u.data_year`;
}

/** The grid's placeholder category when the place and period have no units (state-sum.ts skips it). */
export const NO_CATEGORY = "__none__";

export function compilePlan(plan: NibrsPlan, period: ResolvedPeriod, t: CompileTarget): CompileResult {
  const no = (reason: string): CompileResult => ({ kind: "unsupported", reason });
  // Shadow mode: the raw statement is the answer; the cube's statement rides in a comment for the executor to run beside it and compare.
  const cubeWanted = t.cube === undefined ? cubeFromEnv(process.env, t.root) : t.cube;
  if (cubeWanted?.mode === "shadow") {
    const raw = compilePlan(plan, period, { ...t, cube: null });
    const viaCube = compilePlan(plan, period, { ...t, cube: { ...cubeWanted, mode: "on" } });
    if (raw.kind === "query" && viaCube.kind === "query" && viaCube.query.sql !== raw.query.sql) return { ...raw, query: { ...raw.query, sql: shadowSql(raw.query.sql, viaCube.query.sql) } };
    return raw;
  }
  // A set of years ("in 2019 and 2024"): each year's months only, the last clipped to `through`, grouped by year.
  const yearSet = period.kind === "years" ? [...period.years].sort((a, b) => a - b) : null;
  if (yearSet && !plan.groupings.some((g) => g.dimension === "time.year")) return no("v0 compiles a set of years grouped by year");
  if (plan.measures.length !== 1) return no("v0 compiles one measure");
  const isArrest = /^(?:arrests|group_b_arrests)\./.test(plan.measures[0].id);
  if (plan.timeBasis !== (isArrest ? "arrest_date" : "incident_date"))
    return no(isArrest ? "v0 places arrests by arrest date (P50)" : `v0 places units by incident date, not ${plan.timeBasis}`);
  if (plan.measures[0].filters?.length) return no("v0 compiles plan-level filters only");
  if (plan.transforms.length) return no("v0 compiles plans without transforms");
  if (plan.coverage.cohort !== "all_reporting") return no("v0 compiles the all-reporting cohort only");
  const grid = t.agencies?.length ? [...new Set(t.agencies)].sort() : null;
  const place = plan.geography.places[0];
  if (!grid) {
    if (plan.geography.places.length !== 1) return no("v0 compiles one place");
    if (place.kind !== "agency") return no(`v0 compiles one agency; ${place.kind} totals need status evidence across their agencies (D6) and come later`);
  } else if (plan.groupings[0]?.dimension !== "time.month" || plan.groupings.slice(1).some((g) => g.dimension.startsWith("time.")) || plan.groupings.length > (plan.statistics.length === 1 ? 3 : 2)
    || !(plan.statistics.length === 1 || (plan.statistics.length === 2 && plan.statistics[1].kind === "incidents" && plan.groupings.length === 2)))
    // A monthly grid of one count, by at most one category (coordinator 2026-11-04: a state or national sum by category), with its
    // incidents beside it (P171, a state's clearance by type: P66).
    return no("v0 compiles several agencies as a monthly grid of one count, by at most one category");
  // A national grid (about 17,000 agencies) names them once, in the first CTE (GRID), and every other use reads that CTE: the list is about
  // 230 KB, and four copies made a statement of 1 MB that DuckDB spent more than a second parsing. A state's grid (under BIG_LIST agencies) stays an
  // inline list: `ori IN ('..', ..)` lets DuckDB skip row groups of the raw tables outside the state, `IN (SELECT ..)` does not (Texas raw: 1 s and
  // 380 MB inline, 4 s and 2.4 GB through the CTE), and a short list costs nothing to parse.
  const GRID = "grid_agencies";
  const bigGrid = !!grid && grid.length > BIG_LIST;
  const oriIs = (col: string) => (grid ? (bigGrid ? `${col} IN (SELECT ori FROM ${GRID})` : `${col} IN (${list(grid)})`) : `${col} = ${q((place as { ori: string }).ori)}`);
  if (plan.groupings.some((g) => g.absent !== "show")) return no("v0 shows every category");

  // Groupings: at most one time grouping, first; then attributes of the counted entity.
  const m = plan.measures[0];
  const entity = ENTITY_OF[m.id.split(".")[0]];
  if (!entity) return no(`measure "${m.id}" has no executable definition in v0`);
  const timeDims = plan.groupings.filter((g) => g.dimension.startsWith("time."));
  const attrDims = plan.groupings.filter((g) => !g.dimension.startsWith("time."));
  if (timeDims.length > 1 || timeDims.some((g) => !["time.month", "time.quarter", "time.year"].includes(g.dimension))) return no("v0 groups time by month, quarter or year, once");
  if (timeDims.some((g) => g.bins || g.multiValue)) return no("v0 groups time without bins");
  if (timeDims.length && plan.groupings[0] !== timeDims[0]) return no("v0 puts the time grouping first");
  // Family 5 (ruling 67): a clearance measure (a clearance grouping or selection) places each unit by its CLEARANCE date: an exceptional
  // clearance by incident.exceptional_clearance_date, a clearance by arrest by the incident's earliest arrest date (blank: the incident's
  // own month), an uncleared unit by its incident month. Share denominators stay on the incident's month (data year). Only clearance
  // measures: every other unit keeps its incident-date placement. A single agency's month grain stays on the incident month.
  const clearBasis = !isArrest && clearanceDims(plan).length > 0 && (!!grid || timeDims[0]?.dimension !== "time.month");
  const groupCols: string[] = [];
  const joins: ((read: Read) => string)[] = [];
  for (const g of attrDims) {
    const d = GROUPABLE[entity][g.dimension];
    if (!d || (entity === "victim" && g.dimension === "offense_weapon.weapon" && !t.victimWeapons)) return no(`v0 cannot group ${entity} by ${g.dimension}`);
    if (!!d.multi !== !!g.multiValue) return no(`${g.dimension} ${d.multi ? "has several values per unit: group it as multi-valued" : "has one value per unit, not several"}`);
    if (!!d.age !== !!g.bins) return no(d.age ? `v0 groups ${g.dimension} in bins` : `v0 bins ages only, not ${g.dimension}`);
    const bins = g.bins ?? [];
    if (bins.some((b, i) => b.from > b.to || bins.some((c, j) => j !== i && b.from <= c.to && c.from <= b.to))) return no("age bins must not overlap (P5)");
    // The violent-crime weapon table (victimWeapons): the grouping is the weapon GROUP (firearm 11-15, knife 20, blunt 30, personal 40, other),
    // so the unit query's DISTINCT counts a victim once per group, not once per weapon code (a victim with a handgun and a rifle is one firearm victim).
    const weaponGroup = entity === "victim" && g.dimension === "offense_weapon.weapon" && t.victimWeapons;
    groupCols.push(weaponGroup ? `CASE WHEN ${d.col} IN ('11', '12', '13', '14', '15') THEN '11' WHEN ${d.col} = '20' THEN '20' WHEN ${d.col} = '30' THEN '30' WHEN ${d.col} = '40' THEN '40' ELSE '90' END`
      : g.bins ? (d.binned ? d.binned(g.bins) : ageBins(d.col, g.bins)) : d.col);
    if (d.join) joins.push(d.join);
  }
  if (joins.length > 1) return no("v0 groups by one dimension from another table at a time");
  const groupingJoins = joins.length; // the grouping's own join (the incident header for an hour or a clearance): the offense cube holds that grouping

  // Statistics: a count, and optionally its share within the time grouping.
  const [count, ...rest0] = plan.statistics;
  if (!count || count.kind !== "count" || count.measure !== m.as) return no("v0 compiles a count of the plan's measure first");
  // P66: the count's incidents, beside it (right after the count, before any share).
  const inc = rest0.find((s) => s.kind === "incidents");
  if (inc && (inc.measure !== m.as || rest0[0] !== inc || (m.unit !== "offense" && m.unit !== "victim"))) return no("v0 compiles the incidents of the counted offenses or victims, right after the count");
  const rest = rest0.filter((s) => s !== inc);
  if (rest.length > 1) return no("v0 compiles a count and at most one share");
  const share = rest[0];
  if (share && (share.kind !== "share" || share.measure !== m.as || share.denominator || JSON.stringify(share.within) !== JSON.stringify(timeDims.map((g) => g.dimension)) || !attrDims.length))
    return no("v0 compiles a share only of the counted measure, within the time grouping, over attribute categories");

  // Filters: existences over incident property, the counted unit's weapons, or a victim's relationships.
  const statements: AnswerStatement[] = [];
  const incidentConds: string[] = [];
  const unitConds: ((read: Read) => string)[] = [];
  // Clearance selections (P64, P66): a condition on the counted unit's own incident.
  const clearanceConds: { dimension: string; values: string[] }[] = [];
  const alias = UNIT_ALIAS[entity];
  const codes = MEASURE_CODES[m.id.split(".")[1]] ?? EXTRA_CODES[m.id.split(".")[1]] ?? [];
  /** Conditions on the counted person's own columns, on alias x. */
  const ownConds: ((x: string) => string)[] = [];
  for (const f of plan.filters) {
    if (f.kind === "attribute" && CLEARANCE_COL[f.dimension] && f.op === "in" && f.values?.length) { clearanceConds.push({ dimension: f.dimension, values: f.values.map(String) }); continue; }
    // Increment 7: a condition on the counted person's own attribute ("female victims", "juvenile arrests").
    if (f.kind === "attribute" && f.dimension.split(".")[0] === entity) {
      if (!personCond(alias, f)) return no(`v0 cannot apply ${f.op} on ${f.dimension}`);
      // Kept apart from the incident's conditions: every arrest applies it to standalone Group B arrests too (Codex 04.1).
      ownConds.push((x) => personCond(x, f)!);
      continue;
    }
    // Increment 7: P49, any offender of the unit's incident with the attributes ("assaults by juveniles"). Offender 00
    // (no offender information) has none.
    if (f.kind === "exists" && !f.negate && f.entity === "offender" && f.scope === "incident" && entity !== "offender") {
      const cs = f.where.map((w) => (w.kind === "attribute" && w.dimension.startsWith("offender.") ? personCond("f4", w) : null));
      if (cs.some((c) => !c)) return no("v0 applies offender conditions on the offender's sex, race, ethnicity or age only");
      unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offender")} f4 WHERE ${sameIncident("f4", alias)} AND f4.offender_seq <> '00' AND ${cs.join(" AND ")})`);
      continue;
    }
    // Increment 7: P65, an offender the victim's relationship segments link to it ("victims of offenders who were under 18").
    if (f.kind === "exists" && !f.negate && f.entity === "victim_offender" && f.scope === "victim" && entity === "victim"
      && f.where.every((w) => w.kind === "attribute" && w.dimension.startsWith("victim_offender.offender_"))) {
      const cs = f.where.map((w) => personCond("f4", { ...w, dimension: w.dimension.replace("victim_offender.offender_", "offender.") }));
      if (cs.some((c) => !c)) return no("v0 applies linked-offender conditions on sex, race, ethnicity or age only");
      unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("victim_offender")} r4 JOIN ${read("offender")} f4 ON ${sameIncident("f4", "r4")} AND f4.offender_seq = r4.offender_number
        WHERE ${sameVictim("r4", "v")} AND ${cs.join(" AND ")})`);
      continue;
    }
    // Increment 7: an offender linked by a relationship segment, with that relationship, to a victim of the measure's
    // crime ("offenders ... where the victim was a stranger"); each offender once.
    if (f.kind === "exists" && !f.negate && f.entity === "victim_offender" && f.scope === "offender" && entity === "offender") {
      const w = f.where.length === 1 && f.where[0].kind === "attribute" && f.where[0].dimension === "victim_offender.relationship" && f.where[0].op === "in" && f.where[0].values?.length ? f.where[0] : null;
      if (!w || !codes.length) return no("v0 filters offenders by their relationship to a victim of the counted crime only");
      unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("victim_offender")} r4 JOIN ${read("victim_offense")} vo4 ON ${sameVictim("vo4", "r4")}
        WHERE ${sameIncident("r4", "f")} AND r4.offender_number = f.offender_seq AND r4.offender_relationship IN (${list(w.values!.map(String))}) AND vo4.connected_offense IN (${list(codes)}))`);
      continue;
    }
    if (f.kind === "exists" && !f.negate && f.entity !== "property") {
      const w = f.where.length === 1 && f.where[0].kind === "attribute" && f.where[0].op === "in" && f.where[0].values?.length ? f.where[0] : null;
      const values = (w?.values ?? []).map(String);
      const on = `${f.entity} ${w?.dimension} ${f.scope} ${entity}`;
      if (on === "offense_weapon offense_weapon.weapon offense offense")
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offense_weapon")} w2 WHERE ${sameOffense("w2", "o")} AND ${weaponIn("w2", values)})`);
      else if (on === "offense_weapon offense_weapon.weapon offender offender" && codes.length && !grid)
        // P168: an offender is not linked to one offense, so the offenders of an incident with an offense of the measure's codes that had the weapon.
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offense_weapon")} w2 WHERE ${sameIncident("w2", "f")} AND w2.offense_code IN (${list(codes)}) AND ${weaponIn("w2", values)})`);
      else if (on === "offense_weapon offense_weapon.weapon arrestee arrestee" && codes.length && !grid)
        // P168: an arrest on an incident with an offense of the measure's codes that had the weapon (as an arrest on an incident with an offense of the codes, above).
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offense_weapon")} w2 WHERE ${sameIncident("w2", "a")} AND w2.offense_code IN (${list(codes)}) AND ${weaponIn("w2", values)})`);
      else if (on === "offense_weapon offense_weapon.weapon victim victim")
        // P31: a weapon on the incident's offense segment with the code that connects the victim (one of the measure's
        // codes). A victim names its connected offense by code only (NIBRS data element 24; the victim_offense row's key_occurrence is the VICTIM's numbering, not an offense
        // occurrence), so any segment of that code in the incident counts. That is exact while an incident holds at most one offense segment per code: scripts/check-release-occurrence.py
        // fails a release in which a code repeats (offense or offense_weapon key_occurrence > 1), and none of the 2017-2026 canon2-20261118-host years does.
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offense_weapon")} w2 WHERE ${sameIncident("w2", "vo")} AND w2.offense_code = vo.connected_offense AND ${weaponIn("w2", values)})`);
      else if ((on === "victim victim.victim_count incident incident" || on === "victim victim.victim_count incident offense") && values.join() === "2+")
        // Jeff 2026-12-03: an incident (or an offense of one) with more than one victim segment; the count stays incidents/offenses.
        unitConds.push((read) => `(SELECT COUNT(*) FROM ${read("victim")} v2 WHERE ${sameIncident("v2", "o")}) > 1`);
      else if (on === "offense offense.offense incident arrestee")
        // Increment 6: an arrest on an incident that has an offense with one of the codes.
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("offense")} o2 WHERE ${sameIncident("o2", "a")} AND o2.offense_code IN (${list(values)}))`);
      else if (on === "property_drug property_drug.drug_type incident arrestee")
        // Marijuana and the like: an arrest on an incident whose property records the drug (the drug is the incident's, not the arrestee's).
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("property_drug")} d2 WHERE ${sameIncident("d2", "a")} AND d2.drug_type IN (${list(values)}))`);
      else if (on === "property_drug property_drug.drug_type incident offense")
        // Marijuana drug offenses (ruling 27): an offense segment whose incident's property records the drug; the count stays offenses (ruling 1).
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("property_drug")} d2 WHERE ${sameIncident("d2", "o")} AND d2.drug_type IN (${list(values)}))`);
      else if (on === "victim_offender victim_offender.relationship victim victim")
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("victim_offender")} r2 WHERE ${sameVictim("r2", "v")} AND r2.offender_relationship IN (${list(values)}))`);
      else if (on === "victim_circumstance victim_circumstance.circumstance victim victim")
        // A victim with at least one of the circumstances (element 31), counted once.
        unitConds.push((read) => `EXISTS (SELECT 1 FROM ${read("victim_circumstance")} c2 WHERE ${sameVictim("c2", "v")} AND c2.circumstance IN (${list(values)}))`);
      else return no(`v0 cannot apply an existence over ${f.entity} at ${f.scope} scope to ${entity} counts`);
      continue;
    }
    if (f.kind !== "exists" || f.entity !== "property" || f.scope !== "incident" || f.attribution !== "incident_level_only" || f.negate)
      return no("v0 compiles filters that are existences over incident property, weapons or relationships only");
    const conds: string[] = [];
    for (const w of f.where) {
      const col = w.kind === "attribute" ? PROPERTY_COLUMNS[w.dimension] : undefined;
      if (!col || w.op !== "in" || !w.values?.length) return no(`v0 cannot apply the property condition on ${w.kind === "attribute" ? w.dimension : "?"}`);
      conds.push(`p.${col} IN (${list(w.values.map(String))})`);
    }
    incidentConds.push(conds.join(" AND "));
    if (!statements.includes("property_not_attributed")) statements.push("property_not_attributed");
  }

  const span = period.kind === "years"
    ? { from: `${yearSet![0]}-01`, to: period.through ?? `${yearSet![yearSet!.length - 1]}-12` }
    : { from: period.from, to: period.to };
  const inYears = (col: string) => (yearSet ? ` AND substr(${col}, 1, 4) IN (${list(yearSet.map(String))})` : "");
  const from = span.from.replace("-", ""), to = span.to.replace("-", "");
  const firstYear = Number(span.from.slice(0, 4));
  // A clearance placed by its own date can come from a data year before the period: every built year is scanned.
  const years = isArrest ? (t.arrestYears ?? t.builtYears) : clearBasis ? t.builtYears : t.builtYears.filter((y) => y >= firstYear);
  if (!years.length) return no(`no built data year at or after ${firstYear}`);
  // The agency-month status is the month's own (an arrest month counts whatever its status), so it stays on the built years.
  // Only arrestee and group_b_arrest have a 2016 partition; every other table starts at its first built year (no invented zeros).
  // Gun arrests (12-04): the weapon tables and the incident table (the agency-year gate) also have a 2016 partition, read with the arrest years.
  const armedFirearm = plan.measures[0].id === "arrests.armed_firearm";
  const arrestTables = armedFirearm ? ["arrestee", "group_b_arrest", "arrestee_weapon", "group_b_arrest_weapon", "incident"] : ["arrestee", "group_b_arrest"];
  const yearsFor = (table: string) => (isArrest && (table === "agency_month_status" || !arrestTables.includes(table)) ? t.builtYears : years);
  const read = (table: string) => `read_parquet([${yearsFor(table).map((y) => q(`${t.root}/${table}/data_year=${y}/data.parquet`)).join(", ")}], hive_partitioning = true)`;
  const and = (cs: string[]) => cs.map((c) => `
      AND ${c}`).join("");
  const restFilter = (a: string) => and([...incidentConds.map((c) => `EXISTS (SELECT 1 FROM ${read("property")} p WHERE p.data_year = ${a}.data_year AND p.ori = ${a}.ori AND p.incident_num = ${a}.incident_num AND ${c})`),
    ...unitConds.map((c) => c(read)), ...clearanceConds.map((c) => clearanceCond(read, a, c.dimension, c.values))]);
  const ownFilter = (a: string) => and(ownConds.map((c) => c(a)));
  const incidentFilter = (a: string) => restFilter(a) + ownFilter(a);
  const units = unitsSql(m.id, m.unit, read, groupCols, joins.map((j) => j(read)).join(" "), incidentFilter, { rest: restFilter, own: ownFilter },
    // P120 (Jeff 2026-11-16): victims of a property crime with a victim age (juvenile robbery victims) are counted by victim.
    // P297 (Jeff 2026-11-24): the violent-crime weapon table counts robbery by victim too.
    // Jeff 2026-12-05: robbery and violent-crime victims are broken down by the victim's age, sex, race or ethnicity too.
    // Jeff 2026-12-05: "violent crime with a firearm" counts the four offenses by victim, the firearm on the victim's offense.
    plan.filters.some((f) => (f.kind === "attribute" && f.dimension === "victim.age") || (f.kind === "exists" && f.entity === "offense_weapon" && f.scope === "victim")) || attrDims.some((g) => g.dimension === "offense_weapon.weapon" || /^victim\./.test(g.dimension)));
  if ("error" in units) return no(units.error);
  // The cube read side (flag-gated, off by default): a plan that is exactly one cube cell family is counted from the cube.
  // Only a measure whose whole definition is "the units of these offense codes" may be read from a cube (cubeServesMeasure): a measure with more in its statement than its codes
  // (carjacking, domestic violence, any later one) is never answered from the cube row of the group whose code list it happens to share.
  const cubeCfg = cubeWanted && !clearBasis && !m.id.endsWith(".armed_firearm") && (t.cubeAllMeasures || cubeServesMeasure(m.id)) ? cubeWanted : null;
  // The one condition a cube can hold: the counted person's age between two years, with nothing else conditioning the count (cube.ts ageFilter).
  const af = plan.filters.length === 1 && !m.filters?.length && ownConds.length === 1 && incidentConds.length === 0 && unitConds.length === 0 && clearanceConds.length === 0 && joins.length === 0
    ? plan.filters[0] : null;
  const onlyAgeFilter = af && af.kind === "attribute" && af.dimension.split(".")[1] === "age" && af.op === "between" && af.values?.length === 2
    ? { dimension: af.dimension, lo: Number(af.values[0]), hi: Number(af.values[1]) } : null;
  // The offense cube is asked first and the weapon cube second: with both set, a weapon question (which the offense cube does not hold) is still the weapon cube's.
  const cube: { sql: string; totalSql?: string } | null = cubeCfg && ["offender", "victim", "arrestee", "group_b_arrest"].includes(units.entity) && attrDims.length <= 1 ? cubeUnits({
    cfg: cubeCfg, kind: m.id.startsWith("offenders.") ? "offenders" : m.id.startsWith("victims.") ? "victims" : "arrests",
    codes: MEASURE_CODES[m.id.split(".")[1]] ?? EXTRA_CODES[m.id.split(".")[1]] ?? null,
    allCrimeArrests: m.id === "arrests.all_crime", groupB: units.entity === "group_b_arrest", attribute: attrDims[0] ? { dimension: attrDims[0].dimension, bins: attrDims[0].bins } : null, wantsIncidents: !!inc, years,
    conditioned: !onlyAgeFilter && (plan.filters.length > 0 || !!m.filters?.length || incidentConds.length > 0 || unitConds.length > 0 || clearanceConds.length > 0 || ownConds.length > 0 || joins.length > 0),
    ...(onlyAgeFilter ? { ageFilter: onlyAgeFilter } : {}) }) : ((cubeCfg?.offense && (units.entity === "offense" || units.entity === "incident") && attrDims.length <= 1 && (m.id.startsWith("offenses.") || m.id.startsWith("incidents.")) && !m.id.endsWith(".carjacking") ? cubeOffenseUnits({
    cfg: cubeCfg, entity: units.entity, codes: MEASURE_CODES[m.id.split(".")[1]] ?? EXTRA_CODES[m.id.split(".")[1]] ?? [], attribute: attrDims[0] ? { dimension: attrDims[0].dimension, bins: attrDims[0].bins } : null, wantsIncidents: !!inc, years,
    conditioned: plan.filters.length > 0 || !!m.filters?.length || incidentConds.length > 0 || unitConds.length > 0 || clearanceConds.length > 0 || ownConds.length > 0 || joins.length > groupingJoins }) : null) ?? (cubeCfg?.weapon && units.entity === "offense" && attrDims.length <= 1 && m.id.startsWith("offenses.") && !m.id.endsWith(".carjacking") ? (() => {
    // The weapon cube holds ONE weapon cell per question: the weapon grouping, or the plan's one weapon filter ("firearm", one weapon code), nothing else.
    const wf = plan.filters.length === 1 ? plan.filters[0] : null;
    const weaponFilter = wf && wf.kind === "exists" && !wf.negate && wf.entity === "offense_weapon" && wf.scope === "offense" && wf.where.length === 1 && wf.where[0].kind === "attribute"
      && wf.where[0].dimension === "offense_weapon.weapon" && wf.where[0].op === "in" && wf.where[0].values?.length ? wf.where[0].values.map(String) : null;
    const grouping = attrDims.length === 1 && attrDims[0].dimension === "offense_weapon.weapon";
    return cubeWeaponUnits({ cfg: cubeCfg, codes: MEASURE_CODES[m.id.split(".")[1]] ?? EXTRA_CODES[m.id.split(".")[1]] ?? [], grouping, weaponFilter, wantsIncidents: !!inc, years,
      conditioned: (plan.filters.length > (weaponFilter ? 1 : 0)) || !!m.filters?.length || incidentConds.length > 0 || unitConds.length > (weaponFilter ? 1 : 0) || clearanceConds.length > 0 || ownConds.length > 0
        || (attrDims.length === 1 && !grouping) || (!!weaponFilter && grouping) }); })() : null));
  if (attrDims.some((g) => g.multiValue)) statements.push("categories_overlap");
  // Element 31 filtered: the unknown circumstances the filtered count can't show (a breakdown shows them as a row).
  if ([...plan.filters, ...(m.filters ?? [])].some((f) => f.kind === "exists" && f.entity === "victim_circumstance")) statements.push("circumstance_unknown");
  if (units.entity === "arrestee" || units.entity === "group_b_arrest") statements.push("arrests_counted_once");
  // Jeff 2026-11-12: a national arrest count is the arrests reported, not the FBI's national estimate.
  if (isArrest && plan.geography.places.some((p) => p.kind === "national")) statements.push("arrests_not_estimated");
  const people = peopleFacts(plan);
  if (people.throughIncident) statements.push("arrests_through_incident");
  if (people.allArrests) statements.push("arrests_include_group_b");
  if (people.pair) statements.push("pair_linked");
  if (people.pairCondition) statements.push("pair_condition");
  if (people.offenders) statements.push("offender_records");
  if (people.personFilter) statements.push("unknown_not_counted");
  // P64 for any clearance grouping or selection; P67 where arrests and exceptional clearances are told apart.
  const clr = clearanceDims(plan);
  if (clr.length) statements.push("clearance_as_of_file");
  if (clr.some((d) => d !== "offense.clearance_status")) statements.push("clearance_arrest_first");

  const g = groupCols.map((_, i) => `g${i}`);
  const gSel = g.map((x) => `, ${x}`).join("");
  const key = `(u.data_year, u.ori, u.incident_num, u.sub)`;
  const ikey = `(u.data_year, u.ori, u.incident_num)`;
  // From the cube a row is already a count (w units, wi incidents) of its cell; the raw rows are one unit each.
  const nUnits = cube ? "CAST(SUM(u.w) AS BIGINT)" : `COUNT(DISTINCT ${key})`;
  const nIncidents = cube ? "CAST(SUM(u.wi) AS BIGINT)" : `COUNT(DISTINCT ${ikey})`;
  const inScope = `${oriIs("u.ori")} AND u.ym BETWEEN ${q(from)} AND ${q(to)}${inYears("u.ym")}`;
  // The clearance basis counts by the placement month `cym`; the denominators (month_total) keep the incident month.
  const inScopeC = clearBasis ? `${oriIs("u.ori")} AND u.cym BETWEEN ${q(from)} AND ${q(to)}${inYears("u.cym")}` : inScope;
  const cymCol = `CASE WHEN ce.data_year IS NOT NULL THEN coalesce(nullif(substr(ce.ad, 1, 6), ''), u0.ym)
      WHEN ci.cleared_exceptionally IN ('A', 'B', 'C', 'D', 'E') THEN coalesce(nullif(substr(ci.exceptional_clearance_date, 1, 6), ''), u0.ym) ELSE u0.ym END`;
  // Speed (job AR6): every arrest with no condition already counts every arrest, so a month with any arrest is a month
  // with a count and the any-arrest scan (a second read of every arrest table) adds nothing.
  const anyArrest = isArrest && !(m.id === "arrests.all_crime" && !plan.filters.length && !m.filters?.length);
  // In grid mode every month and status is per agency (O: the ori column and join key).
  const O = grid ? "ori, " : "";
  const parts = [
    ...(bigGrid ? [`${GRID} AS (SELECT ${oriRows(grid!)} AS ori)`] : []),
    // Speed (Jeff 12-05, city lists): units0 is read twice (scoped, scoped_c), so DuckDB materializes it and cannot carry the later agency
    // condition into the scan; the same condition is applied inside it, so only the asked agencies are joined and counted.
    ...(clearBasis ? [`units0 AS (SELECT * FROM (${units.sql}) WHERE ${oriIs("ori")})`,
      `units AS (SELECT u0.*, ${cymCol} AS cym FROM units0 u0
        LEFT JOIN (SELECT data_year, ori, incident_num, cleared_exceptionally, exceptional_clearance_date FROM ${read("incident")} WHERE ${oriIs("ori")}) ci ON ci.data_year = u0.data_year AND ci.ori = u0.ori AND ci.incident_num = u0.incident_num
        LEFT JOIN (SELECT data_year, ori, incident_num, min(nullif(arrest_date, '')) AS ad FROM ${read("arrestee")} WHERE ${oriIs("ori")} GROUP BY data_year, ori, incident_num) ce ON ce.data_year = u0.data_year AND ce.ori = u0.ori AND ce.incident_num = u0.incident_num)`] : [`units AS (${cube ? cube.sql : units.sql})`]),
    `scoped AS (SELECT * FROM units u WHERE ${inScope})`,
    ...(clearBasis ? [`scoped_c AS (SELECT * FROM units u WHERE ${inScopeC})`] : []),
    // Overlapping categories (a weapon grouping from the cube): the month's total counts each offense once, from the cube's own total rows.
    ...(cube?.totalSql ? [`totals AS (${cube.totalSql})`, `scoped_t AS (SELECT * FROM totals u WHERE ${inScope})`] : []),
    // Every month of the period, so a month with no rows still gets a status.
    `spine AS (SELECT ${O}ym FROM (SELECT strftime(d, '%Y%m') AS ym FROM range(DATE ${q(`${span.from}-01`)}, DATE ${q(`${span.to}-01`)} + INTERVAL 1 MONTH, INTERVAL 1 MONTH) r(d))${grid ? (bigGrid ? ` CROSS JOIN ${GRID} a` : ` CROSS JOIN (SELECT unnest([${list(grid)}]) AS ori) a`) : ""} WHERE TRUE${inYears("ym")})`,
    `status AS (SELECT ${O}CAST(data_year AS VARCHAR) || lpad(CAST(month AS VARCHAR), 2, '0') AS ym, status
      FROM ${read("agency_month_status")} WHERE ${oriIs("ori")})`,
    // The month's own total of the measure: the evidence for the month and every share's denominator.
    `month_total AS (SELECT ${grid ? "u.ori, " : ""}u.ym, ${nUnits} AS n, ${nIncidents} AS ni FROM ${cube?.totalSql ? "scoped_t" : "scoped"} u GROUP BY ${grid ? "u.ori, " : ""}u.ym)`,
    `month_cells AS (SELECT ${grid ? "s.ori, " : ""}s.ym, coalesce(t.n, 0) AS den, coalesce(t.ni, 0) AS deni,
      CASE WHEN coalesce(st.status, 'UNKNOWN') <> 'REPORTED_CRIMES' AND coalesce(t.n, 0) > 0 THEN ${
        // Arrests (Jeff 2026-11-12, "Yes, count them"): a month's status describes its crime reports, not its arrests; an
        // arrest dated in a month reported as zero crimes or not reported (an arrest on an older incident, say) is real
        // and counted, not a conflict. Crimes too (Jeff 2026-11-21, adopting Savant's rule, P183): a month with offense rows counts them
        // whatever its status flag says (a zero report or unknown flag with rows is a VALUE, about 0.3% of agency-months); a zero flag with no
        // rows stays a gap (the REPORTED_ZERO and UNKNOWN branches below).
        "'VALUE'"}${anyArrest ? `
           WHEN aa.ym IS NOT NULL THEN 'VALUE'` : ""}
           WHEN coalesce(st.status, 'UNKNOWN') = 'REPORTED_ZERO' THEN ${
        // One agency (Jeff 2026-11-16): a month reported as zero crimes is NOT reported: left out, blank, never 0. A state or
        // group sum (grid) keeps the zero report: it adds nothing, and the month is present when any agency has rows.
        grid ? "'REPORTED_ZERO'" : "'NOT_REPORTED'"}
           WHEN coalesce(st.status, 'UNKNOWN') <> 'REPORTED_CRIMES' THEN 'UNKNOWN'
           ELSE 'VALUE' END AS month_cell
      FROM spine s LEFT JOIN status st USING (${O}ym) LEFT JOIN month_total t USING (${O}ym)${anyArrest ? ` LEFT JOIN any_arrest aa USING (${O}ym)` : ""})`,
  ];
  // Arrests (job AR3, following Jeff's "Yes, count them"): a month with any arrest (Group A not M, or a standalone Group
  // B arrest) is a reported month for every arrest question, whatever its status, so an agency that sent arrests in a
  // month with no crime report has a known 0 for arrests of another kind, not a blank.
  if (anyArrest) parts.splice(parts.length - 1, 0, `any_arrest AS (SELECT DISTINCT ${O}ym FROM (
      SELECT ori, substr(arrest_date, 1, 6) AS ym FROM ${read("arrestee")} WHERE coalesce(multiple_arrestee_indicator, '') <> 'M'
      UNION ALL SELECT ori, substr(arrest_date, 1, 6) AS ym FROM ${read("group_b_arrest")} WHERE identical_to_line_no IS NULL)
      WHERE ${oriIs("ori")} AND ym BETWEEN ${q(from)} AND ${q(to)})`);
  if (g.length) {
    // Every category that occurs in the place and period, in every month.
    // In grid mode, a placeholder category when none occurs (Codex state-categories review 01.1): the cross join below
    // would otherwise drop every agency-month and its status; the state sum reads coverage from it and skips it in sums.
    // P192: a clearance-type table lists every type even when none occurred (one agency too), so its months keep their statuses.
    const placeholder = grid || (attrDims.length === 1 && attrDims[0].dimension === "offense.clearance_type");
    const sc = clearBasis ? "scoped_c" : "scoped";
    parts.push(`cats AS (SELECT DISTINCT ${g.join(", ")} FROM ${sc}${placeholder ? ` UNION ALL SELECT ${g.map(() => `'${NO_CATEGORY}'`).join(", ")} WHERE NOT EXISTS (SELECT 1 FROM ${sc})` : ""})`);
    // In grid mode (a state's or the nation's agencies, state-sum.ts) each agency's categories are its own: the agency is
    // carried through and joined on (coordinator 2026-11-04: a state or national sum by category).
    parts.push(`counted AS (SELECT ${grid ? "u.ori, " : ""}u.${clearBasis ? "cym AS ym" : "ym"}${g.map((x) => `, u.${x}`).join("")}, ${nUnits} AS n, ${nIncidents} AS ni FROM ${sc} u GROUP BY ALL)`);
    parts.push(`cells AS (SELECT ${grid ? "mc.ori, " : ""}mc.ym${g.map((x) => `, c.${x}`).join("")}, mc.den, mc.month_cell, coalesce(k.n, 0) AS n, coalesce(k.ni, 0) AS ni,
      mc.month_cell AS cell
      FROM month_cells mc CROSS JOIN cats c
      LEFT JOIN counted k ON k.ym = mc.ym${grid ? " AND k.ori = mc.ori" : ""}${g.map((x) => ` AND k.${x} IS NOT DISTINCT FROM c.${x}`).join("")})`);
  } else {
    if (clearBasis) {
      // A clearance selection with no grouping: the count is by placement month, the month's status from the incident month.
      parts.push(`counted AS (SELECT ${grid ? "u.ori, " : ""}u.cym AS ym, ${nUnits} AS n, ${nIncidents} AS ni FROM scoped_c u GROUP BY ALL)`);
      parts.push(`cells AS (SELECT ${grid ? "mc.ori, " : ""}mc.ym, mc.den, mc.month_cell, coalesce(k.n, 0) AS n, coalesce(k.ni, 0) AS ni, mc.month_cell AS cell
        FROM month_cells mc LEFT JOIN counted k ON k.ym = mc.ym${grid ? " AND k.ori = mc.ori" : ""})`);
    } else
    parts.push(`cells AS (SELECT ${O}ym, den, month_cell, den AS n, deni AS ni, month_cell AS cell FROM month_cells)`);
  }

  const grain = timeDims[0]?.dimension === "time.month" ? "month" : timeDims[0]?.dimension === "time.year" ? "year" : timeDims[0]?.dimension === "time.quarter" ? "quarter" : "total";
  const known = (c: string) => `${c} IN ('VALUE', 'REPORTED_ZERO')`;
  // One agency: a year or total sums the months with crimes reported and leaves out the zero-report ones (NOT_REPORTED), which it names
  // (`left_out`); it is blank only when a month is unknown or no month has crimes. A state or group sum keeps "every month known".
  const kn = (c: string) => (grid ? known(c) : `${c} IN ('VALUE', 'REPORTED_ZERO', 'NOT_REPORTED')`);
  const allLeftOut = (c: string) => (grid ? "FALSE" : `bool_and(${c} = 'NOT_REPORTED')`);
  const countName = ident(count.as), shareName = share ? ident(share.as) : "";
  let body: string;
  if (grain === "month") {
    const shareCols = share ? `,
      CASE WHEN cell = 'VALUE' AND den > 0 THEN n::DOUBLE / den END AS ${shareName},
      CASE WHEN ${known("cell")} AND den = 0 THEN 'UNAVAILABLE' ELSE cell END AS ${ident(`${share.as}_status`)}` : "";
    body = `SELECT ${O}substr(ym, 1, 4) || '-' || substr(ym, 5, 2) AS period${gSel},
      CASE WHEN ${known("cell")} THEN n END AS ${countName}, cell AS ${ident(`${count.as}_status`)}${grid && g.length ? ", den" : ""}${inc ? `,
      CASE WHEN ${known("cell")} THEN ni END AS ${ident(inc.as)}, cell AS ${ident(`${inc.as}_status`)}` : ""}${shareCols}
      FROM cells ORDER BY ${O}ym${gSel}`;
  } else {
    // A year or total is a sum of months: known only when every month of it is. A share of a year divides by the year's
    // own units, which (one unit, one category) is the sum of its months' totals.
    // A quarter (P71, coordinator 2026-11-02: by category too) is a sum of its three months, under the same rule.
    const pk = grain === "year" ? `substr(ym, 1, 4) AS period, ` : grain === "quarter" ? `substr(ym, 1, 4) || '-Q' || CAST((CAST(substr(ym, 5, 2) AS INTEGER) + 2) // 3 AS VARCHAR) AS period, ` : "";
    const rolled = (c: string) => `CASE WHEN bool_or(${c} = 'EVIDENCE_CONFLICT') THEN 'EVIDENCE_CONFLICT' WHEN bool_and(${kn(c)}) THEN CASE WHEN bool_and(${c} = 'REPORTED_ZERO') THEN 'REPORTED_ZERO' WHEN ${allLeftOut(c)} THEN 'NOT_REPORTED' ELSE 'VALUE' END ELSE 'UNKNOWN' END`;
    const leftOut = grid ? "" : `, coalesce(string_agg(CASE WHEN cell = 'NOT_REPORTED' THEN ym END, ',' ORDER BY ym), '') AS left_out`;
    const shareCols = share ? `,
      CASE WHEN bool_and(${kn("cell")}) AND NOT ${allLeftOut("cell")} AND sum(den) > 0 THEN sum(n)::DOUBLE / sum(den) END AS ${shareName},
      CASE WHEN bool_or(cell = 'EVIDENCE_CONFLICT') THEN 'EVIDENCE_CONFLICT' WHEN NOT bool_and(${kn("cell")}) THEN 'UNKNOWN' WHEN ${allLeftOut("cell")} THEN 'NOT_REPORTED'
           WHEN sum(den) = 0 THEN 'UNAVAILABLE' ELSE 'VALUE' END AS ${ident(`${share.as}_status`)}` : "";
    body = `SELECT ${pk}${g.join(", ")}${g.length ? ", " : ""}
      CASE WHEN bool_and(${kn("cell")}) AND NOT ${allLeftOut("cell")} THEN sum(n) END AS ${countName}, ${rolled("cell")} AS ${ident(`${count.as}_status`)}${inc ? `,
      CASE WHEN bool_and(${kn("cell")}) AND NOT ${allLeftOut("cell")} THEN sum(ni) END AS ${ident(inc.as)}, ${rolled("cell")} AS ${ident(`${inc.as}_status`)}` : ""}${shareCols}${leftOut}
      FROM cells${grain === "year" || grain === "quarter" || g.length ? ` GROUP BY ${[...(grain === "year" || grain === "quarter" ? ["1"] : []), ...g].join(", ")} ORDER BY ${[...(grain === "year" || grain === "quarter" ? ["1"] : []), ...g].join(", ")}` : ""}`;
  }
  // `den` (grid mode by category only): the agency-month's own total of the measure, for a state sum's year total and shares.
  const columns = [...(grid ? ["ori"] : []), ...(grain === "total" ? [] : ["period"]), ...attrDims.map((x) => x.dimension), count.as, `${count.as}_status`, ...(grid && g.length && grain === "month" ? ["den"] : []), ...(inc ? [inc.as, `${inc.as}_status`] : []), ...(share ? [share.as, `${share.as}_status`] : []), ...(grain !== "month" && !grid ? ["left_out"] : [])];
  const sql = `WITH ${parts.join(",\n")}\n${body}`;
  return { kind: "query", query: { sql, columns, scanYears: years, refuseOn: ["EVIDENCE_CONFLICT"], statements } };
}
