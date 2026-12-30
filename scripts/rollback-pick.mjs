#!/usr/bin/env node
// Picks the commit Rollback Harbor puts back (40a). Prints `sha=<commit>`. Only a commit already on main can be picked.
import { execFileSync } from "node:child_process";

/** The version before the live one: the newest successful deploy of a different commit. `runs` are newest first. */
export function previousDeploy(runs) {
  const ok = (runs ?? []).filter((r) => r.conclusion === "success" && /^[0-9a-f]{40}$/.test(r.head_sha ?? "") && r.head_branch === "main");
  return ok.find((r) => r.head_sha !== ok[0].head_sha)?.head_sha ?? null;
}
async function main() {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, TO = "" } = process.env, to = TO.trim().toLowerCase();
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let sha;
  if (to) {
    if (!/^[0-9a-f]{7,40}$/.test(to)) throw new Error("Give a commit as 7 to 40 letters and digits, or leave the box empty.");
    try { sha = git("rev-parse", "--verify", `${to}^{commit}`); } catch { throw new Error(`There is no commit ${to} here.`); }
  } else {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/deploy.yml/runs?status=success&branch=main&per_page=50`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} for the list of deploys.`);
    sha = previousDeploy((await r.json()).workflow_runs);
    if (!sha) throw new Error("No earlier deploy was found. Give a commit instead.");
  }
  try { git("merge-base", "--is-ancestor", sha, "origin/main"); } catch { throw new Error(`${sha.slice(0, 7)} is not on main, so it can't be deployed.`); }
  console.error(`Going back to ${git("log", "-1", "--format=%h %s", sha)}`);
  console.log(`sha=${sha}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
