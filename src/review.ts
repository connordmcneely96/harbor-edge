// A pull request, laid out for a phone (runway 299 / 649Q). Plain code sorts the files into the order a person reads
// them: the change itself, then its tests, the words, and last the files that machines write. It only reads.

export type PullFile = { filename: string; status: string; additions: number; deletions: number; patch?: string; previous_filename?: string };
export const CHAPTERS = [["code", "The change"], ["tests", "Its tests"], ["docs", "Words and rules"], ["setup", "Settings and workflows"], ["made", "Copied or generated"]] as const;
export type Chapter = (typeof CHAPTERS)[number][0];

/** Which part of the story a file belongs to. */
export function chapterOf(path: string): Chapter {
  if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|setup\.sh|registry\.json|skills-data\.ts)$|^\.claude\/skills\/|\/web-guides\/|\.(png|jpe?g|webp|woff2?|ico|pdf)$|\.min\.js$/.test(path)) return "made";
  if (/(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$/.test(path)) return "tests";
  if (/^\.github\/|(^|\/)(wrangler\.toml|package\.json|tsconfig\.json|[\w.-]+\.config\.\w+|harbor\.config\.env)$/.test(path)) return "setup";
  if (/\.(md|txt)$/i.test(path)) return "docs";
  return "code";
}

const FILE_LINES = 240, ALL_LINES = 2400;
/** The files by chapter, biggest change first, with long ones cut and said to be cut. `secret`: names and counts only. */
export function layOut(files: PullFile[], { secret = false } = {}) {
  let left = ALL_LINES;
  const out = CHAPTERS.map(([key, name]) => ({
    key, name,
    files: files.filter((f) => chapterOf(f.filename) === key).sort((a, b) => b.additions + b.deletions - a.additions - a.deletions).map((f) => {
      const base = { path: f.filename, was: f.previous_filename ?? null, status: f.status, add: f.additions, del: f.deletions };
      if (secret || key === "made" || !f.patch || left <= 0) return { ...base, patch: null, cut: 0 };
      const lines = f.patch.split("\n"), take = Math.min(lines.length, FILE_LINES, left);
      left -= take;
      return { ...base, patch: lines.slice(0, take).join("\n"), cut: lines.length - take };
    }),
  })).filter((c) => c.files.length);
  return out;
}

/** One word for the checks: red beats running beats green; none is said as none. */
export function checksWord(runs: { status?: string; conclusion?: string | null }[]): "failed" | "running" | "passed" | "none" {
  if (runs.some((r) => ["failure", "timed_out", "cancelled", "action_required", "startup_failure"].includes(String(r.conclusion)))) return "failed";
  if (runs.some((r) => r.status !== "completed")) return "running";
  return runs.length ? "passed" : "none";
}
