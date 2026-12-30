/**
 * Why a check went red (runway 91 / 641Q): the machine, or the change. A run that stops while it is being set up (checkout, Node,
 * installing packages, a runner that never started) has not tested anything, so it says nothing about the code. Read from the job's
 * own step list on GitHub: no model, no guess. When it can't be read, that is what it says.
 */
export interface Step { name?: string; conclusion?: string | null }
export interface Job { name?: string; conclusion?: string | null; steps?: Step[] }
export type Cause = "environment" | "change" | "unread";
export interface Why { cause: Cause; where: string }

const SETUP = /^(?:set ?up job|initiali[sz]e containers|(?:pre |run )?actions\/|run (?:npm (?:ci|install)|npx --yes|pip install|apt-get|corepack)\b|(?:install|set ?up)\s|post |complete job)/i;
/** GitHub's own words for "the runner failed, not a step". */
const NO_RUN = new Set(["startup_failure", "stale"]);
/** A change to these can break the install itself, so a failed install is then the change's doing. */
const INSTALLS = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|requirements[\w.-]*\.txt|\.nvmrc|\.npmrc)$|^\.github\//;
const words = (s: unknown) => String(s ?? "").replace(/[`*_<>[\]()@\r\n]/g, "").trim().slice(0, 60);

/** One failed job: where it stopped, and which of the two that means. Null when it didn't fail. */
export function whyJob(j: Job): Why | null {
  if (!j.conclusion || ["success", "skipped", "neutral"].includes(j.conclusion)) return null;
  if (NO_RUN.has(j.conclusion)) return { cause: "environment", where: words(j.name) || "the run" };
  const step = (j.steps ?? []).find((s) => s.conclusion === "failure" || s.conclusion === "timed_out" || s.conclusion === "cancelled");
  if (!step) return { cause: "unread", where: words(j.name) };
  return { cause: SETUP.test(step.name ?? "") ? "environment" : "change", where: words(step.name) };
}
/** All failed jobs together. One real failure is enough to blame the change; the machine is only blamed when nothing else failed. */
export function whyRed(jobs: Job[], files: string[] | null): Why {
  const all = jobs.map(whyJob).filter((x): x is Why => !!x);
  const change = all.find((x) => x.cause === "change");
  if (change) return change;
  const unread = all.find((x) => x.cause === "unread");
  if (unread || !all.length) return unread ?? { cause: "unread", where: "" };
  // The install failed and this change touches what gets installed, or we can't tell: don't call it the machine.
  if (!files) return { cause: "unread", where: all[0]!.where };
  return files.some((f) => INSTALLS.test(f)) ? { cause: "change", where: all[0]!.where } : all[0]!;
}
export function redText(w: Why): string {
  if (w.cause === "environment") return `it stopped at "${w.where}", before any test ran. That is the machine, not the change. Run the checks again before anyone fixes code.`;
  if (w.cause === "change") return `"${w.where}" failed. The builder or a person needs to look.`;
  return "the builder or a person needs to look.";
}
