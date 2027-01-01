// Read a pull request on the phone (runway 299 / 649Q): what it says, whether its checks pass, and the change in the order a
// person reads it. Tap a line to leave a note; the notes go back to the builder together (304). A person on Harbor's merge
// list can merge it here (305); the server checks every rule again.

import { el } from "./progress.js";
import { createReview } from "./notes.js";
import { rich } from "./rich.js";
import { mintSession } from "./session.js";

/** "https://github.com/o/r/pull/12" → { repo, pr }, or null. */
export function pullOf(href) { const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?:[/?#].*)?$/.exec(href ?? ""); return m ? { repo: m[1], pr: Number(m[2]) } : null; }

/** A patch as lines: { kind: add|del|same|jump, text, n }. n = the line number in the new file; a removed line has none. */
export function patchLines(patch) {
  let n = 0;
  return String(patch ?? "").split("\n").map((l) => (l.startsWith("@@") ? { kind: "jump", at: Number(/^@@ -\S+ \+(\d+)/.exec(l)?.[1] ?? 1), text: l.replace(/^@@[^@]*@@\s?/, "") || "…" } : l.startsWith("+") ? { kind: "add", text: l.slice(1) } : l.startsWith("-") ? { kind: "del", text: l.slice(1) } : { kind: "same", text: l.replace(/^ /, "") })).filter((l) => !l.text.startsWith("\\ No newline")).map((l) => { if (l.kind === "jump") { n = l.at - 1; return { kind: l.kind, text: l.text }; } return l.kind === "del" ? l : { ...l, n: ++n }; });
}
const STATE = { open: ["Open", "tide"], draft: ["Draft", "line-strong"], merged: ["Merged", "brand"], closed: ["Closed", "line-strong"] };
const CHECKS = { passed: "Checks pass", failed: "A check failed", running: "Checks are running", none: "No checks ran", unknown: "Checks could not be read" };

/** Two taps: the first says exactly what happens. `merge` posts and answers { ok, text }. */
function mergeBox(d, merge, tag) {
  const box = el("div", "merge"), go = el("button", "btn-signal pull-go", "Merge"), said = el("p", "hint", d.merge.block ?? ""); go.type = "button"; said.setAttribute("role", "status");
  if (d.merge.block) { box.append(said); return box; }
  let sure = 0, back = 0;
  go.addEventListener("click", async () => {
    if (!sure || Date.now() - sure < 600) { // the first tap, or a double tap by accident
      if (!sure) { sure = Date.now(); go.textContent = `Yes, merge #${d.pr} into main`; said.textContent = "Every check passed. This doesn't deploy anything."; back = setTimeout(() => { sure = 0; go.textContent = "Merge"; said.textContent = ""; }, 8000); }
      return;
    }
    clearTimeout(back); go.disabled = true; go.textContent = "Merging…"; said.textContent = "";
    const a = await merge({ repo: d.repo, pr: d.pr, sha: d.merge.sha }).catch(() => ({ ok: false, text: "The connection dropped. Look on GitHub before you try again." }));
    go.remove(); said.textContent = a.ok ? `${a.text} It goes live when you run Deploy Harbor.` : a.text;
    if (a.ok) { tag.textContent = STATE.merged[0]; tag.style.setProperty("--t", `var(--${STATE.merged[1]})`); const run = el("a", "btn-ghost pull-go", "Open Deploy Harbor"); run.href = `https://github.com/${d.repo}/actions/workflows/deploy.yml`; run.target = "_blank"; run.rel = "noopener noreferrer"; box.append(run); }
  });
  box.append(go, said); return box;
}

const RISK_WORD = { low: "Low risk", medium: "Medium risk", high: "High risk", "could not compare": "Risk: could not compare", "nothing found": "Risk: nothing found" };
/** The risk card (runway 282). It only sorts: no button here decides anything. Missing notes say "not on record", never a guess. */
export function riskCard(r) {
  const box = el("section", "risk-card"), word = typeof r?.word === "string" ? r.word : "could not compare";
  box.dataset.risk = RISK_WORD[word] ? word : "could not compare"; box.setAttribute("aria-label", "Change risk card");
  box.append(el("p", "risk-word", RISK_WORD[word] ?? "Risk: could not compare"));
  const rows = el("dl", "facts flat"), row = (k, v, bad) => { const x = el("div"), dd = el("dd", bad ? "bad" : "", v); x.append(el("dt", "", k), dd); rows.append(x); };
  const said = (v) => (typeof v === "string" && v.trim() ? v : "not on record");
  row("Why", said(r?.why)); row("Before", said(r?.before)); row("After", said(r?.after));
  row("Reviewed by", !Array.isArray(r?.reviewers) ? "could not read the reviews" : r.reviewers.length ? r.reviewers.join(", ") : "no review yet");
  row("How to undo", typeof r?.undo === "string" && r.undo.trim() ? r.undo : "Not ready: no way to undo it is on record", !(typeof r?.undo === "string" && r.undo.trim()));
  row("Size", Number.isFinite(r?.size) ? `${r.size} lines` : "could not be counted");
  box.append(rows);
  if (Array.isArray(r?.reasons) && r.reasons.length) { const ul = el("ul", "risk-why"); for (const t of r.reasons) ul.append(el("li", "", t)); box.append(ul); }
  box.append(el("p", "hint", "It only sorts. It approves nothing."));
  return box;
}

export function pullBody(d, merge, send) {
  const box = el("div", "pull"), top = el("div", "sp-top"), tag = el("span", "sp-state", STATE[d.state]?.[0] ?? d.state);
  tag.style.setProperty("--t", `var(--${STATE[d.state]?.[1] ?? "line-strong"})`);
  top.append(el("p", "sp-name", d.title), tag); box.append(top);
  try { box.append(riskCard(d.risk)); } catch { /* the card is a help, never a gate */ }
  const facts = el("dl", "facts flat");
  const fact = (k, v, bad) => { const r = el("div"), dd = el("dd", bad ? "bad" : "", v); r.append(el("dt", "", k), dd); facts.append(r); };
  const failed = d.checks.runs.filter((r) => r.state !== "success" && r.state !== "running" && r.state !== "skipped" && r.state !== "neutral").map((r) => r.name);
  fact("Checks", CHECKS[d.checks.word] + (failed.length ? `: ${failed.join(", ")}` : ""), d.checks.word === "failed");
  if (d.conflicts) fact("Merge", "Has conflicts with main", true);
  fact("Size", `${d.files} file${d.files === 1 ? "" : "s"}, ${d.add} added, ${d.del} removed`);
  if (d.by) fact("By", d.by);
  box.append(facts);
  try { // one quiet line; if this part fails the screen still opens
    const n = d.needs, line = n === undefined ? null : n && typeof n.line === "string" ? n.line : "Could not check whether this needs a person";
    if (line) { const q = el("p", "hint needs", line); q.dataset.needs = n?.ask ? "yes" : n ? "no" : "unknown"; box.prepend(q); }
  } catch { /* the line is a help, never a gate */ }
  const here = d.state === "open" && d.merge && merge; // only people on the merge list are sent `merge`
  if (here) box.append(mergeBox(d, merge, tag));
  const lead = d.state === "open" && (!here || d.merge.block);
  const go = el("a", lead ? "btn-signal pull-go" : "btn-ghost pull-go", lead ? "Review and merge on GitHub" : "Open on GitHub"); go.href = d.url; go.target = "_blank"; go.rel = "noopener noreferrer"; go.dataset.github = "1";
  box.append(go);
  if (d.body.trim()) { const s = el("details", "pull-part"); s.open = true; s.append(el("summary", "", "What it says"), rich(d.body)); box.append(s); }
  if (d.first?.length) { const f = el("div", "look"), ul = el("ul"); f.append(el("p", "look-h", "Look at these first")); for (const t of d.first) ul.append(el("li", "", t)); f.append(ul); box.append(f); }
  const review = createReview(d, send), marks = [];
  if (review) box.append(review.bar);
  if (d.secret) box.append(el("p", "hint", "This repo is private, so its code is shown only on GitHub."));
  for (const c of d.chapters) {
    const s = el("details", "pull-part"); s.open = c.key === "code" && !d.secret;
    const sum = el("summary", "", c.name); sum.append(el("span", "sp-count", `${c.files.length} file${c.files.length === 1 ? "" : "s"}`)); s.append(sum);
    for (const f of c.files) {
      const name = el("span", "file-name", f.path), n = el("span", "file-n"); n.append(el("b", "plus", `+${f.add}`), el("b", "minus", `−${f.del}`));
      if (!f.patch) { const r = el("div", "file flat"); r.append(name, n); s.append(r); continue; }
      const x = el("details", "file"), h = el("summary"); h.append(name, n); x.append(h);
      if (review) { marks.push(x); x.classList.toggle("done", review.has(f.path)); }
      x.addEventListener("toggle", () => { // drawn when opened
        if (!x.open || x.childElementCount > 1) return;
        const pre = el("div", "patch"); pre.setAttribute("tabindex", "0"); pre.setAttribute("aria-label", `Changes in ${f.path}`);
        for (const l of patchLines(f.patch)) { const row = el("div", `l ${l.kind}`, l.text || " "); if (review && l.n) { row.dataset.n = l.n; } if (l.kind === "add" || l.kind === "del") row.prepend(el("span", "sr", l.kind === "add" ? "added: " : "removed: ")); pre.append(row); }
        x.append(pre);
        if (review) {
          // Tap a line for a note on it. The button below does the same for the whole file, for a keyboard or a screen reader.
          pre.addEventListener("click", (e) => { const l = e.target.closest(".l"), n = Number(l?.dataset.n); if (n && !String(getSelection())) review.edit(l, f.path, n); });
          const row = el("div", "fix-row"), note = el("button", "btn-ghost", "Note on this file"), next = el("button", "btn-ghost", "Read, next file"); note.type = next.type = "button";
          note.addEventListener("click", () => review.edit(row, f.path, null));
          next.addEventListener("click", () => {
            review.read(f.path); x.classList.add("done"); x.open = false;
            const to = marks.slice(marks.indexOf(x) + 1).concat(marks).find((m) => !m.classList.contains("done")); if (!to) { review.bar.scrollIntoView({ block: "center" }); return; }
            to.closest(".pull-part").open = true; to.open = true; to.querySelector("summary").focus({ preventScroll: true }); to.scrollIntoView({ block: "start" });
          });
          row.append(note, next); x.append(el("p", "hint", "Tap a line to leave a note on it."), row);
        }
        if (f.cut) x.append(el("p", "hint", `${f.cut} more lines on GitHub.`));
      });
      s.append(x);
    }
    box.append(s);
  }
  review?.total(marks.length);
  if (d.more) box.append(el("p", "hint", `${d.more} more files on GitHub.`));
  return box;
}

export function createPull({ api, apex, sheet, merged }) {
  const merge = async (body) => {
    const send = () => fetch(`${api}/api/v1/pull/merge`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let r = await send(); if (r.status === 401 && apex && (await mintSession(apex))) r = await send(); // a 401 means nothing was done
    const j = await r.json().catch(() => null), ok = r.ok && j?.ok === true; if (ok) merged?.();
    return { ok, text: j?.text ?? j?.error ?? "Harbor didn't answer. Look on GitHub before you try again." };
  };
  const fix = async (body) => {
    const go = () => fetch(`${api}/api/v1/pull/fix`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let r = await go(); if (r.status === 401 && apex && (await mintSession(apex))) r = await go(); // a 401 means nothing was sent
    const j = await r.json().catch(() => null);
    return { ok: r.ok && j?.ok === true, text: j?.text ?? j?.error ?? "Harbor didn't answer. Look on GitHub before you send it again." };
  };
  let seq = 0;
  return async function open(p, href) {
    const mine = ++seq; sheet.open(`${p.repo.split("/")[1]} #${p.pr}`, el("p", "hint", "Reading the pull request…"), { wide: true });
    const get = () => fetch(`${api}/api/v1/pull?repo=${encodeURIComponent(p.repo)}&pr=${p.pr}`, { credentials: "include", headers: { accept: "application/json" } });
    let r = await get().catch(() => null);
    if (r?.status === 401 && apex && (await mintSession(apex))) r = await get().catch(() => null);
    const d = r?.ok ? await r.json().catch(() => null) : null;
    if (mine !== seq || !sheet.isOpen) return;
    if (d?.chapters) return sheet.fill(pullBody(d, merge, fix));
    const no = el("div"), a = el("a", "btn-ghost pull-go", "Open on GitHub"); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; a.dataset.github = "1";
    no.append(el("p", "hint", !r ? "No connection." : r.status === 404 ? "Harbor only opens pull requests from its own repos." : "Harbor can't read this one right now."), a); sheet.fill(no);
  };
}
