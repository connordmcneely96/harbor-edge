/**
 * Merge from Harbor (runway 305 / 649W). Connor's yes, 29 Dec 2026: a person named in MERGE_MEMBERS may merge a pull request
 * from the app, when every check is green and it is still the commit they were shown. Harbor never merges by itself.
 *
 * This file holds the pure decisions; IntakeBrain (src/intake.ts) makes the calls.
 */

import { checksWord } from "./review";

/** Rowboat member IDs only, comma-separated. A display name never counts: anyone can change theirs. Empty = nobody. */
export function mayMerge(list: string | undefined, memberId: string | null | undefined): boolean {
  return !!memberId && (list ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(memberId);
}

export interface MergePull { state: string; draft?: boolean; merged?: boolean; mergeable?: boolean | null; changed_files: number; head: { sha: string; repo?: { full_name?: string } | null }; base: { ref: string; repo: { full_name?: string; private: boolean; default_branch?: string } } }
export interface CheckRun { name: string; status: string; conclusion: string | null; app?: { slug?: string } | null }

/** Why this pull request can't be merged from here, in words for the screen, or null when it can. `files` = the paths it changes. */
export function mergeBlock(repo: string, p: MergePull, files: { filename: string; previous_filename?: string }[], runs: CheckRun[] | null): string | null {
  if (p.merged) return "It is already merged.";
  if (p.state !== "open") return "It is closed.";
  if (p.draft) return "It is still a draft.";
  if (p.base.repo.private !== false) return "This repo is private. Harbor can't show you its code, so merge it on GitHub.";
  if (p.base.ref !== (p.base.repo.default_branch ?? "main")) return `It goes into ${p.base.ref}, not main. Merge it on GitHub.`;
  if (p.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase()) return "It comes from outside this repo. Read it and merge it on GitHub.";
  if (!runs) return "Its checks can't be read right now.";
  const word = checksWord(runs);
  if (word === "failed") return "A check failed.";
  if (word === "running") return "Its checks are still running.";
  // The one check the repo asks for (the main guard looks for the same name), run by GitHub Actions itself.
  if (!runs.some((r) => r.name === "check" && r.conclusion === "success" && r.app?.slug === "github-actions")) return "The required check hasn't passed on this commit.";
  if (p.mergeable === false) return "It has conflicts with main.";
  if (p.mergeable !== true) return "GitHub is still working out whether it fits main. Open it again in a moment.";
  // A change must not be waved through by a check it edits.
  if (files.length < p.changed_files) return "It changes too many files to check here. Merge it on GitHub.";
  if (files.some((f) => [f.filename, f.previous_filename ?? ""].some((n) => /^\.github\//i.test(n)))) return "It changes the workflows that check and deploy Harbor. Read those and merge it on GitHub.";
  return null;
}
