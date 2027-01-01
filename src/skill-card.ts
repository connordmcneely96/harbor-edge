// Runway 198 (part 1): a plain, honest card for every skill before anyone adds it.
// Pure code: no network, no model, no clock, no secrets. Skill text is strictly data.

export type FingerprintStatus = "same as checked" | "changed since checked" | "never checked" | "could not compare";

export const NOT_ON_RECORD = "not on record";
export const NO_LICENCE_FOUND = "no licence found";
export const NOT_TESTED_HERE = "not tested here";
export const NONE_ON_RECORD = "none on record";
export const MAX_CARD_LINES = 9;

export const NOT_TESTED = "not tested";
export const EVAL_VERDICTS = ["helps", "no difference", "harms", "too few", "not valid"] as const;

export interface EvalFacts {
  /** Verdict saved in docs/skill-evals/<skill>/results.json; absent when no results are kept. */
  verdict?: string | null;
  /** Fingerprint of the version that was tried. */
  testedFingerprint?: string | null;
  /** Fingerprint of the skill today; absent when the folder could not be read. */
  currentFingerprint?: string | null;
  /** Why the results could not be read. */
  error?: string | null;
}

export interface EvalWords {
  /** "current": the verdict belongs to this version. The rest are not verdicts. */
  state: "current" | "changed" | "not tested" | "could not read" | "could not compare";
  words: string;
}

/**
 * One verdict belongs to one version. A changed skill is "tested before it changed", never its old verdict.
 * "Could not read", "could not compare" and "not tested" are three different answers.
 */
export function evalWords(facts: EvalFacts | null | undefined): EvalWords {
  const error = cleanOneLine(facts?.error, 120);
  if (facts?.error) return { state: "could not read", words: `could not read the results${error && error !== NOT_ON_RECORD ? ` (${error})` : ""}` };
  const verdict = typeof facts?.verdict === "string" ? facts.verdict.trim() : "";
  if (!verdict) return { state: "not tested", words: NOT_TESTED };
  if (!(EVAL_VERDICTS as readonly string[]).includes(verdict)) return { state: "could not read", words: `could not read the results (unknown verdict "${cleanOneLine(verdict, 30)}")` };
  const was = typeof facts?.testedFingerprint === "string" ? facts.testedFingerprint.trim() : "";
  const now = typeof facts?.currentFingerprint === "string" ? facts.currentFingerprint.trim() : "";
  if (!was) return { state: "could not compare", words: `${verdict}, but the version tried is not on record` };
  if (!now) return { state: "could not compare", words: `${verdict}, but today's version could not be read` };
  if (was !== now) return { state: "changed", words: `tested before it changed (was: ${verdict})` };
  return { state: "current", words: verdict };
}

export interface SkillFacts {
  name?: string | null;
  maker?: string | null;
  purpose?: string | null;
  usedByHere?: readonly string[] | null;
  realRunsCount?: number | null;
  ourTestResult?: string | null;
  licence?: string | null;
  sizeBytes?: number | null;
  touches?: readonly string[] | null;
  currentFingerprint?: string | null;
  checkedFingerprint?: string | null;
  siteName?: string | null;
  siteStars?: number | null;
  siteDownloads?: number | null;
}

export interface SkillCard {
  name: string;
  maker: string;
  purpose: string;
  usedByHere: string;
  timesUsed: string;
  ourTestResult: string;
  licence: string;
  size: string;
  touches: string;
  fingerprintStatus: FingerprintStatus;
  fingerprintShort: string;
  checkedFingerprintShort: string;
  siteNumbers: string;
}

const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const URL_RE = /https?:\/\/\S+/gi;
const MD_LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
const HARBOR_MENTION_RE = /\[@?([^\]]+)\]\(#(?:member|space):[^)]+\)/g;
const BARE_MENTION_RE = /(?:^|\s)@[\w-]+/g;

/**
 * Clean untrusted skill text to one plain line: strip links, mentions, and hidden characters.
 * Words like "approve me" stay as plain text and are never treated as commands.
 */
export function cleanOneLine(raw: unknown, maxLen = 120): string {
  if (typeof raw !== "string") return "";
  let s = raw
    .normalize("NFKC")
    .replace(/\s+/g, " ") // before the hidden characters: a line break is one of those, and two words must not become one
    .replace(HIDDEN_CHARS, "")
    .replace(HARBOR_MENTION_RE, "$1")
    .replace(MD_LINK_RE, "$1")
    .replace(URL_RE, "")
    .replace(BARE_MENTION_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > maxLen) {
    s = s.slice(0, maxLen - 1).trimEnd() + "…";
  }
  return s;
}

function shortFp(fp: unknown): string {
  const s = typeof fp === "string" ? fp.normalize("NFKC").replace(HIDDEN_CHARS, "").trim() : "";
  if (!s) return NOT_ON_RECORD;
  return s.slice(0, 12);
}

function formatSize(bytes: unknown): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return NOT_ON_RECORD;
  }
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSiteNumbers(facts: SkillFacts): string {
  const site = cleanOneLine(facts.siteName, 40);
  const parts: string[] = [];
  if (typeof facts.siteStars === "number" && Number.isFinite(facts.siteStars) && facts.siteStars >= 0) {
    parts.push(`${Math.floor(facts.siteStars).toLocaleString("en-US")} stars`);
  }
  if (typeof facts.siteDownloads === "number" && Number.isFinite(facts.siteDownloads) && facts.siteDownloads >= 0) {
    parts.push(`${Math.floor(facts.siteDownloads).toLocaleString("en-US")} downloads`);
  }
  if (parts.length === 0) return NOT_ON_RECORD;
  const label = site || "site not on record";
  return `${label}: ${parts.join(", ")} (not our rating)`;
}

/**
 * Build a complete SkillCard. Missing facts say "not on record"; missing licence says "no licence found".
 */
export function skillCard(facts: SkillFacts | null | undefined): SkillCard {
  if (!facts || typeof facts !== "object") {
    return {
      name: "could not read",
      maker: NOT_ON_RECORD,
      purpose: NOT_ON_RECORD,
      usedByHere: NOT_ON_RECORD,
      timesUsed: NONE_ON_RECORD,
      ourTestResult: NOT_TESTED_HERE,
      licence: NO_LICENCE_FOUND,
      size: NOT_ON_RECORD,
      touches: NOT_ON_RECORD,
      fingerprintStatus: "never checked",
      fingerprintShort: NOT_ON_RECORD,
      checkedFingerprintShort: NOT_ON_RECORD,
      siteNumbers: NOT_ON_RECORD,
    };
  }

  const currRaw = typeof facts.currentFingerprint === "string" ? facts.currentFingerprint.trim() : "";
  const chkRaw = typeof facts.checkedFingerprint === "string" ? facts.checkedFingerprint.trim() : "";

  let fingerprintStatus: FingerprintStatus;
  if (!chkRaw) {
    fingerprintStatus = "never checked";
  } else if (!currRaw) {
    fingerprintStatus = "could not compare"; // we have the old one but not today's: that is not "changed"
  } else if (currRaw === chkRaw) {
    fingerprintStatus = "same as checked";
  } else {
    fingerprintStatus = "changed since checked";
  }

  const usedBy = Array.isArray(facts.usedByHere)
    ? facts.usedByHere.map((u) => cleanOneLine(u, 40)).filter(Boolean)
    : null;

  const touchesList = Array.isArray(facts.touches)
    ? facts.touches.map((t) => cleanOneLine(t, 40)).filter(Boolean)
    : null;

  const hasRealRuns =
    typeof facts.realRunsCount === "number" && Number.isFinite(facts.realRunsCount) && facts.realRunsCount > 0;

  const licenceClean = cleanOneLine(facts.licence, 60);
  const testClean = cleanOneLine(facts.ourTestResult, 60);

  return {
    name: cleanOneLine(facts.name, 60) || NOT_ON_RECORD,
    maker: cleanOneLine(facts.maker, 60) || NOT_ON_RECORD,
    purpose: cleanOneLine(facts.purpose, 100) || NOT_ON_RECORD,
    usedByHere: usedBy && usedBy.length > 0 ? usedBy.join(", ") : NONE_ON_RECORD,
    timesUsed: hasRealRuns ? `${Math.floor(facts.realRunsCount!)} real run${Math.floor(facts.realRunsCount!) === 1 ? "" : "s"}` : NONE_ON_RECORD,
    ourTestResult: testClean || NOT_TESTED_HERE,
    licence: licenceClean || NO_LICENCE_FOUND,
    size: formatSize(facts.sizeBytes),
    touches: touchesList && touchesList.length > 0 ? touchesList.join(", ") : NOT_ON_RECORD,
    fingerprintStatus,
    fingerprintShort: shortFp(currRaw),
    checkedFingerprintShort: shortFp(chkRaw),
    siteNumbers: formatSiteNumbers(facts),
  };
}

/**
 * List what differs between two skill cards, one line each. Never picks a winner.
 */
export function compareCards(a: SkillCard | null | undefined, b: SkillCard | null | undefined): string[] {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") {
    return ["could not read one or both cards"];
  }
  const fields: Array<[keyof SkillCard, string]> = [
    ["name", "Name"],
    ["maker", "Maker"],
    ["purpose", "Purpose"],
    ["usedByHere", "Used by"],
    ["timesUsed", "Times used"],
    ["ourTestResult", "Our test"],
    ["licence", "Licence"],
    ["size", "Size"],
    ["touches", "Touches"],
    ["fingerprintStatus", "Check status"],
    ["fingerprintShort", "Fingerprint"],
    ["siteNumbers", "Site numbers"],
  ];

  const diffs: string[] = [];
  for (const [key, label] of fields) {
    if (a[key] !== b[key]) {
      diffs.push(`${label}: "${a[key]}" vs "${b[key]}"`);
    }
  }
  if (diffs.length === 0) return ["nothing found"];
  return diffs;
}

/**
 * Format a SkillCard into at most 9 phone-sized lines.
 * If the fingerprint changed since it was checked, that line is always FIRST.
 */
export function cardWords(card: SkillCard | null | undefined): string[] {
  if (!card || typeof card !== "object") return ["could not read"];

  const fpLine =
    card.fingerprintStatus === "changed since checked"
      ? `CHANGED SINCE CHECKED: ${card.fingerprintShort} (was ${card.checkedFingerprintShort})`
      : `Check: ${card.fingerprintStatus} (${card.fingerprintShort})`;

  const lines: string[] =
    card.fingerprintStatus === "changed since checked"
      ? [
          fpLine,
          `${card.name} — ${card.maker}`,
          `Purpose: ${card.purpose}`,
          `Test: ${card.ourTestResult}`,
          `Used: ${card.timesUsed} (${card.usedByHere})`,
          `Licence: ${card.licence}`,
          `Size: ${card.size}`,
          `Touches: ${card.touches}`,
          `Site: ${card.siteNumbers}`,
        ]
      : [
          `${card.name} — ${card.maker}`,
          `Purpose: ${card.purpose}`,
          fpLine,
          `Test: ${card.ourTestResult}`,
          `Used: ${card.timesUsed} (${card.usedByHere})`,
          `Licence: ${card.licence}`,
          `Size: ${card.size}`,
          `Touches: ${card.touches}`,
          `Site: ${card.siteNumbers}`,
        ];

  return lines.slice(0, MAX_CARD_LINES);
}
