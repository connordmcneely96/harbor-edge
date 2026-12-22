/**
 * T05 (runway 56) · The Atlas as a table.
 *
 * Parses Atlas rows and returns the links for one phase, never a Held or care-list link.
 * A row that cannot be read is counted and reported, never dropped in silence.
 * Pure: no network, no storage, no clock. Loading the real table is a later sprint, so the
 * caller hands the table in (text or rows). This file holds no Atlas content.
 *
 * Input shapes:
 * - a Markdown table whose header names the fields (column order does not matter);
 * - an array of objects keyed by field name;
 * - an array of arrays, the first of which is the header.
 * Field names ignore case, spaces, underscores, hyphens and backticks, and accept the
 * spellings "licence"/"license" and "licence word"/"license word".
 */

export const ATLAS_VERSION = "atlas-v1";

export const ATLAS_FIELDS = ["id", "title", "link", "section", "phase", "licence", "held", "careList"] as const;
export type AtlasField = (typeof ATLAS_FIELDS)[number];

export interface AtlasRow {
  id: string;
  title: string;
  link: string;
  section: string;
  phase: string;
  /** The licence word, as written. */
  licence: string;
  held: boolean;
  careList: boolean;
  /** 1-based position of the row among the table's data rows. */
  row: number;
}

export interface UnreadableRow {
  /** 1-based position of the row among the table's data rows. */
  row: number;
  reasons: string[];
}

export interface AtlasTable {
  rows: AtlasRow[];
  unreadable: UnreadableRow[];
  /** Problems with the table as a whole (for example a missing column). */
  problems: string[];
  counts: {
    /** Every data row handed in, readable or not. */
    input: number;
    read: number;
    unreadable: number;
  };
}

export interface AtlasPhaseResult {
  phase: string;
  /** Readable rows of this phase that are neither Held nor on the care list. */
  rows: AtlasRow[];
  /** The links of those rows, in table order. */
  links: string[];
  /** Readable rows of this phase left out because they are Held or on the care list. */
  excluded: { row: number; id: string; why: ("held" | "care list")[] }[];
  unreadable: UnreadableRow[];
  problems: string[];
  counts: {
    input: number;
    read: number;
    unreadable: number;
    /** Readable rows of this phase, before leaving Held and care-list rows out. */
    inPhase: number;
    returned: number;
    excluded: number;
    /** Readable rows of other phases. */
    otherPhases: number;
  };
}

export type AtlasInput = string | readonly unknown[];

const ALIASES: Record<string, AtlasField> = {
  id: "id",
  title: "title",
  link: "link",
  section: "section",
  phase: "phase",
  licence: "licence",
  license: "licence",
  licenceword: "licence",
  licenseword: "licence",
  held: "held",
  carelist: "careList",
  care: "careList",
};

const REQUIRED: AtlasField[] = ["id", "title", "link", "phase", "held", "careList"];

function fieldOf(name: unknown): AtlasField | null {
  if (typeof name !== "string") return null;
  const key = name.toLowerCase().replace(/[\s_\-\x60*]/g, "");
  return ALIASES[key] ?? null;
}

const TRUE_WORDS = new Set(["yes", "y", "true", "1", "x", "✓", "held", "care", "care list", "carelist", "care-list"]);
const FALSE_WORDS = new Set(["", "no", "n", "false", "0", "-", "—", "–"]);

/** yes/no flag, or null when the cell cannot be read as one. */
function flag(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === undefined || v === null) return null; // not said is not "no": the row is reported instead
  if (typeof v === "number") return v === 1 ? true : v === 0 ? false : null;
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  return null;
}

const cellText = (v: unknown): string | null => {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return null;
};

/** Splits one Markdown table line into cells; "\|" is a literal pipe. */
function splitMarkdownRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (c === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (cells: string[]): boolean => cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim()));

/** Turns any accepted input into a header plus data rows (arrays of cells or objects). */
function toTable(input: AtlasInput): { header: unknown[] | null; data: unknown[]; problems: string[] } {
  const problems: string[] = [];
  if (typeof input === "string") {
    const lines = input.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes("|"));
    if (!lines.length) return { header: null, data: [], problems: ["no table found in the text"] };
    const header = splitMarkdownRow(lines[0]!);
    let rest = lines.slice(1);
    if (rest.length && isSeparator(splitMarkdownRow(rest[0]!))) rest = rest.slice(1);
    return { header, data: rest.map(splitMarkdownRow), problems };
  }
  if (!Array.isArray(input)) return { header: null, data: [], problems: ["input is neither table text nor a list of rows"] };
  if (!input.length) return { header: [], data: [], problems };
  const first = input[0];
  if (Array.isArray(first)) {
    return { header: first as unknown[], data: input.slice(1), problems };
  }
  if (first && typeof first === "object") {
    const names = new Set<string>();
    for (const r of input) if (r && typeof r === "object" && !Array.isArray(r)) for (const k of Object.keys(r)) names.add(k);
    return { header: [...names], data: [...input], problems };
  }
  return { header: null, data: [...input], problems: ["the first row is not a header or a row"] };
}

const HELD = /^held\b/i;
const CARE = /^care[\s_-]?list\b/i;

/** One spelling per link, to spot the same link in two rows. */
const linkKey = (link: string): string => link.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/#.*$/, "").replace(/\/+$/, "");

function readRow(raw: unknown, columns: Map<AtlasField, unknown>, n: number, width: number | null): AtlasRow | UnreadableRow {
  const reasons: string[] = [];
  const get = (f: AtlasField): unknown => {
    const col = columns.get(f);
    if (col === undefined) return undefined;
    if (Array.isArray(raw)) return raw[col as number];
    return (raw as Record<string, unknown>)[col as string];
  };

  if (Array.isArray(raw)) {
    if (width !== null && raw.length !== width) reasons.push(`has ${raw.length} cells, the header has ${width}`);
  } else if (!raw || typeof raw !== "object") {
    return { row: n, reasons: ["row is not an object or a list of cells"] };
  }

  const textOf = (f: AtlasField, label: string): string => {
    const t = cellText(get(f));
    if (t === null) { reasons.push(`${label} is not text`); return ""; }
    return t;
  };
  const id = textOf("id", "id");
  const title = textOf("title", "title");
  const link = textOf("link", "link");
  const section = textOf("section", "section");
  const phase = textOf("phase", "phase");
  const licence = textOf("licence", "licence word");

  if (!id) reasons.push("id is missing");
  if (!title) reasons.push("title is missing");
  if (!link) reasons.push("link is missing");
  if (!phase) reasons.push("phase is missing");

  const heldRaw = get("held");
  const held = flag(heldRaw);
  if (held === null) reasons.push(`held ${JSON.stringify(heldRaw)} is not yes or no`);
  const careRaw = get("careList");
  const care = flag(careRaw);
  if (care === null) reasons.push(`care list ${JSON.stringify(careRaw)} is not yes or no`);

  if (reasons.length) return { row: n, reasons };
  return {
    id, title, link, section, phase, licence,
    // The Atlas also marks a row by its section or licence word, so either one counts, whatever the flag says.
    held: held! || HELD.test(licence) || HELD.test(section),
    careList: care! || CARE.test(licence) || CARE.test(section),
    row: n,
  };
}

/** Reads every Atlas row. Unreadable rows are counted and listed with their reasons. */
export function parseAtlas(input: AtlasInput): AtlasTable {
  const { header, data, problems } = toTable(input);
  const unreadable: UnreadableRow[] = [];
  const rows: AtlasRow[] = [];

  const columns = new Map<AtlasField, unknown>();
  let width: number | null = null;
  if (header) {
    const objects = data.length > 0 ? data.every((d) => d && typeof d === "object" && !Array.isArray(d)) : typeof input !== "string" && !Array.isArray(input[0]);
    header.forEach((name, i) => {
      const f = fieldOf(name);
      if (f && !columns.has(f)) columns.set(f, objects ? name : i);
    });
    if (!objects) width = header.length;
    const missing = REQUIRED.filter((f) => !columns.has(f));
    if (missing.length && (data.length || header.length)) {
      problems.push(`missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`);
    }
    if (missing.length) {
      data.forEach((_, i) => unreadable.push({ row: i + 1, reasons: [`table is missing column(s): ${missing.join(", ")}`] }));
      return finish(rows, unreadable, problems, data.length);
    }
  } else {
    data.forEach((_, i) => unreadable.push({ row: i + 1, reasons: [...problems] }));
    return finish(rows, unreadable, problems, data.length);
  }

  data.forEach((raw, i) => {
    const r = readRow(raw, columns, i + 1, width);
    if ("reasons" in r) unreadable.push(r);
    else rows.push(r);
  });
  return finish(rows, unreadable, problems, data.length);
}

function finish(rows: AtlasRow[], unreadable: UnreadableRow[], problems: string[], input: number): AtlasTable {
  unreadable.sort((a, b) => a.row - b.row);
  return { rows, unreadable, problems, counts: { input, read: rows.length, unreadable: unreadable.length } };
}

const samePhase = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The links (and rows) for one phase. Never a Held or care-list row. */
export function atlasForPhase(input: AtlasInput | AtlasTable, phase: string): AtlasPhaseResult {
  const table = isTable(input) ? input : parseAtlas(input as AtlasInput);
  const want = typeof phase === "string" ? phase.trim() : "";
  const problems = [...table.problems];
  if (!want) problems.push("no phase was named");

  const inPhase = want ? table.rows.filter((r) => samePhase(r.phase, want)) : [];
  // A link that is Held or on the care list in any row, in any phase, stays out everywhere.
  const heldLinks = new Set(table.rows.filter((r) => r.held).map((r) => linkKey(r.link)));
  const careLinks = new Set(table.rows.filter((r) => r.careList).map((r) => linkKey(r.link)));
  const why = (r: AtlasRow): ("held" | "care list")[] => [
    ...(heldLinks.has(linkKey(r.link)) ? ["held" as const] : []),
    ...(careLinks.has(linkKey(r.link)) ? ["care list" as const] : []),
  ];
  const rows = inPhase.filter((r) => !why(r).length);
  const excluded = inPhase.filter((r) => why(r).length).map((r) => ({ row: r.row, id: r.id, why: why(r) }));
  const otherPhases = want ? table.rows.length - inPhase.length : table.rows.length;

  return {
    phase: want,
    rows,
    links: rows.map((r) => r.link),
    excluded,
    unreadable: table.unreadable,
    problems,
    counts: {
      input: table.counts.input,
      read: table.counts.read,
      unreadable: table.counts.unreadable,
      inPhase: inPhase.length,
      returned: rows.length,
      excluded: excluded.length,
      otherPhases,
    },
  };
}

function isTable(v: unknown): v is AtlasTable {
  return !!v && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as AtlasTable).rows)
    && Array.isArray((v as AtlasTable).unreadable) && !!(v as AtlasTable).counts;
}
