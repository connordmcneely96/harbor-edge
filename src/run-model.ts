// Runway 177 · Every run says which model did it.
//
// For each model call: the model asked for, the model that answered if the provider said so, and whether it was a
// fallback. Not known is "not recorded"; a default is never written as if it were the answer. Names only: no prompt
// text and no answer text pass through here. Pure code, no Worker types.

export const NOT_RECORDED = "not recorded";
const NAME_MAX = 80;

export interface RunModel { asked?: string | null; answered?: string | null; fallback?: boolean }

/** A model name as plain words: letters, digits and . _ - / : @ only; anything else becomes a space, then it is trimmed and cut. */
export function plainModel(name: unknown): string {
  if (typeof name !== "string") return "";
  return name.normalize("NFKC").replace(/[^A-Za-z0-9._\-/:@]+/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim();
}

/** The stored form: a short JSON string of clean names. Empty fields are left out (= not recorded). */
export function encodeRunModel(m: RunModel): string {
  const o: Record<string, unknown> = {};
  const a = plainModel(m?.asked), r = plainModel(m?.answered);
  if (a) o.a = a;
  if (r) o.r = r;
  if (m?.fallback === true) o.f = 1;
  return JSON.stringify(o);
}

/** Reads a stored value. Old rows (null, empty, not JSON) give all-unknown, never an error. */
export function decodeRunModel(raw: unknown): RunModel {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== "object") return {};
    return { asked: plainModel(o.a) || null, answered: plainModel(o.r) || null, fallback: o.f === 1 };
  } catch {
    return {};
  }
}

/** One short phrase for a step's line, e.g. "model asked X, answered Y (fallback)". */
export function describeRunModel(raw: unknown): string {
  const m = typeof raw === "object" && raw !== null ? (raw as RunModel) : decodeRunModel(raw);
  const a = plainModel(m.asked) || NOT_RECORDED, r = plainModel(m.answered) || NOT_RECORDED;
  return `model asked ${a}, answered ${r}${m.fallback ? " (fallback)" : ""}`;
}

/** For a build: the model named in the builder's own record (its run line). Unknown or odd → not recorded. */
export function builderModel(recorded: unknown): RunModel {
  const n = plainModel(recorded);
  return { asked: null, answered: n || null };
}
