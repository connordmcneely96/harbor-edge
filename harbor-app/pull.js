// Read a pull request on the phone (runway 299 / 649Q): what it says, whether its checks pass, and the change in the order a
// person reads it. Merging stays on GitHub, where the rules for it live.

import { el } from "./progress.js";
import { rich } from "./rich.js";
import { mintSession } from "./session.js";

/** "https://github.com/o/r/pull/12" → { repo, pr }, or null. */
export function pullOf(href) { const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?:[/?#].*)?$/.exec(href ?? ""); return m ? { repo: m[1], pr: Number(m[2]) } : null; }

/** A patch as lines: { kind: add|del|same|jump, text }. */
export function patchLines(patch) {
  return String(patch ?? "").split("\n").map((l) => (l.startsWith("@@") ? { kind: "jump", text: l.replace(/^@@[^@]*@@\s?/, "") || "…" } : l.startsWith("+") ? { kind: "add", text: l.slice(1) } : l.startsWith("-") ? { kind: "del", text: l.slice(1) } : { kind: "same", text: l.replace(/^ /, "") })).filter((l) => !l.text.startsWith("\\ No newline"));
}
const STATE = { open: ["Open", "tide"], draft: ["Draft", "line-strong"], merged: ["Merged", "brand"], closed: ["Closed", "line-strong"] };
const CHECKS = { passed: "Checks pass", failed: "A check failed", running: "Checks are running", none: "No checks ran", unknown: "Checks could not be read" };

export function pullBody(d) {
  const box = el("div", "pull"), top = el("div", "sp-top"), tag = el("span", "sp-state", STATE[d.state]?.[0] ?? d.state);
  tag.style.setProperty("--t", `var(--${STATE[d.state]?.[1] ?? "line-strong"})`);
  top.append(el("p", "sp-name", d.title), tag); box.append(top);
  const facts = el("dl", "facts flat");
  const fact = (k, v, bad) => { const r = el("div"), dd = el("dd", bad ? "bad" : "", v); r.append(el("dt", "", k), dd); facts.append(r); };
  const failed = d.checks.runs.filter((r) => r.state !== "success" && r.state !== "running" && r.state !== "skipped" && r.state !== "neutral").map((r) => r.name);
  fact("Checks", CHECKS[d.checks.word] + (failed.length ? `: ${failed.join(", ")}` : ""), d.checks.word === "failed");
  if (d.conflicts) fact("Merge", "Has conflicts with main", true);
  fact("Size", `${d.files} file${d.files === 1 ? "" : "s"}, ${d.add} added, ${d.del} removed`);
  if (d.by) fact("By", d.by);
  box.append(facts);
  const go = el("a", d.state === "open" ? "btn-signal pull-go" : "btn-ghost pull-go", d.state === "open" ? "Review and merge on GitHub" : "Open on GitHub"); go.href = d.url; go.target = "_blank"; go.rel = "noopener noreferrer"; go.dataset.github = "1";
  box.append(go);
  if (d.body.trim()) { const s = el("details", "pull-part"); s.open = true; s.append(el("summary", "", "What it says"), rich(d.body)); box.append(s); }
  if (d.secret) box.append(el("p", "hint", "This repo is private, so its code is shown only on GitHub."));
  for (const c of d.chapters) {
    const s = el("details", "pull-part"); s.open = c.key === "code" && !d.secret;
    const sum = el("summary", "", c.name); sum.append(el("span", "sp-count", `${c.files.length} file${c.files.length === 1 ? "" : "s"}`)); s.append(sum);
    for (const f of c.files) {
      const name = el("span", "file-name", f.path), n = el("span", "file-n"); n.append(el("b", "plus", `+${f.add}`), el("b", "minus", `−${f.del}`));
      if (!f.patch) { const r = el("div", "file flat"); r.append(name, n); s.append(r); continue; }
      const x = el("details", "file"), h = el("summary"); h.append(name, n); x.append(h);
      x.addEventListener("toggle", () => { // drawn when opened
        if (!x.open || x.childElementCount > 1) return;
        const pre = el("div", "patch"); pre.setAttribute("tabindex", "0"); pre.setAttribute("aria-label", `Changes in ${f.path}`);
        for (const l of patchLines(f.patch)) { const row = el("div", `l ${l.kind}`, l.text || " "); if (l.kind === "add" || l.kind === "del") row.prepend(el("span", "sr", l.kind === "add" ? "added: " : "removed: ")); pre.append(row); }
        x.append(pre); if (f.cut) x.append(el("p", "hint", `${f.cut} more lines on GitHub.`));
      });
      s.append(x);
    }
    box.append(s);
  }
  if (d.more) box.append(el("p", "hint", `${d.more} more files on GitHub.`));
  return box;
}

export function createPull({ api, apex, sheet }) {
  let seq = 0;
  return async function open(p, href) {
    const mine = ++seq; sheet.open(`${p.repo.split("/")[1]} #${p.pr}`, el("p", "hint", "Reading the pull request…"), { wide: true });
    const get = () => fetch(`${api}/api/v1/pull?repo=${encodeURIComponent(p.repo)}&pr=${p.pr}`, { credentials: "include", headers: { accept: "application/json" } });
    let r = await get().catch(() => null);
    if (r?.status === 401 && apex && (await mintSession(apex))) r = await get().catch(() => null);
    const d = r?.ok ? await r.json().catch(() => null) : null;
    if (mine !== seq || !sheet.isOpen) return;
    if (d?.chapters) return sheet.fill(pullBody(d));
    const no = el("div"), a = el("a", "btn-ghost pull-go", "Open on GitHub"); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; a.dataset.github = "1";
    no.append(el("p", "hint", !r ? "No connection." : r.status === 404 ? "Harbor only opens pull requests from its own repos." : "Harbor can't read this one right now."), a); sheet.fill(no);
  };
}
