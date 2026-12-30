// Review notes (runway 304 / 649V): what you want changed, by file and line, kept on this device until it is sent. All notes go
// to the builder together, on the same pull request. Also which files you have read, so a long change can be read in pieces.

import { el } from "./progress.js";
import { toast } from "./pwa.js";

export const NOTE_LEN = 600, NOTES_MAX = 12;
const KEY = "harbor-review";
const all = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; } };
/** The saved review of one pull request. After a new commit the notes stay, but line numbers and read marks no longer hold. */
export function loadReview(id, sha, store = all()) {
  const r = store[id];
  if (!r) return { sha, notes: [], read: [] };
  return r.sha === sha ? { sha, notes: r.notes ?? [], read: r.read ?? [] } : { sha, notes: (r.notes ?? []).map((n) => ({ ...n, line: null })), read: [] };
}
function save(id, r) {
  const a = all(); if (r.notes.length || r.read.length) a[id] = { ...r, at: Date.now() }; else delete a[id];
  const keep = Object.entries(a).sort((x, y) => (y[1].at ?? 0) - (x[1].at ?? 0)).slice(0, 20);
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* full or off: the notes still live on this screen */ }
}
const where = (n) => (n.path ? `${n.path.split("/").pop()}${n.line ? `, line ${n.line}` : ""}` : "The whole pull request");

/** One pull request's review. `send(body)` posts it and answers { ok, text }. Null when notes can't go anywhere. */
export function createReview(d, send) {
  if (!send || !d.fix?.open || !d.sha) return null;
  const id = `${d.repo}#${d.pr}`, r = loadReview(id, d.sha), bar = el("div", "fix"), list = el("ol", "fix-list"), said = el("p", "hint"), go = el("button", "btn-signal pull-go"), whole = el("button", "btn-ghost", "Note on the whole change"), count = el("p", "hint read-n");
  go.type = whole.type = "button"; said.setAttribute("role", "status"); let files = 0;
  const words = () => { const n = r.notes.length; return n === 1 ? "Send 1 note to the builder" : `Send ${n} notes to the builder`; };
  function draw() {
    save(id, r); go.textContent = words(); go.hidden = !r.notes.length; list.hidden = !r.notes.length;
    count.textContent = files ? `${Math.min(files, r.read.length)} of ${files} file${files === 1 ? "" : "s"} read` : "";
    list.replaceChildren(...r.notes.map((n, i) => {
      const li = el("li", ""), x = el("button", "btn-ghost", "Remove"); x.type = "button"; x.setAttribute("aria-label", `Remove the note on ${where(n)}`);
      x.addEventListener("click", () => { r.notes.splice(i, 1); draw(); toast("Note removed", { label: "Undo", for: 5000, run: () => { r.notes.splice(i, 0, n); draw(); } }); });
      const t = el("div"); t.append(el("b", "", where(n)), el("p", "", n.text)); li.append(t, x); return li;
    }));
  }
  /** A small editor right where the note belongs. One at a time. */
  function edit(after, path, line) {
    document.querySelector(".fix-edit")?.remove();
    if (r.notes.length >= NOTES_MAX) { said.textContent = `${NOTES_MAX} notes is the most at once. Send these first.`; return; }
    const f = el("form", "fix-edit"), l = el("label", "", `What should change${line ? ` on line ${line}` : ""}?`), t = el("textarea"), row = el("div", "fix-row"), no = el("button", "btn-ghost", "Cancel"), ok = el("button", "btn-signal", "Add note");
    t.rows = 3; t.maxLength = NOTE_LEN; no.type = "button"; ok.type = "submit"; l.append(t); row.append(no, ok); f.append(l, row);
    no.addEventListener("click", () => f.remove());
    f.addEventListener("submit", (e) => { e.preventDefault(); const text = t.value.trim(); if (!text) { t.focus(); return; } r.notes.push({ path, line, text }); f.remove(); draw(); toast(`Noted. ${r.notes.length === 1 ? "Send it" : "Send them"} from the top when you're done.`); });
    after.after(f); t.focus(); f.scrollIntoView({ block: "nearest" });
  }
  whole.addEventListener("click", () => edit(whole, "", null));
  go.addEventListener("click", async () => {
    go.disabled = true; go.textContent = "Sending…"; said.textContent = "";
    const a = await send({ repo: d.repo, pr: d.pr, sha: d.sha, notes: r.notes.map(({ path, line, text }) => ({ path, line, text })) }).catch(() => ({ ok: false, text: "The connection dropped. Your notes are kept. Look on GitHub before you send again." }));
    go.disabled = false; said.textContent = a.text; if (a.ok) { r.notes = []; whole.hidden = true; } draw();
  });
  const s = d.fix.sent;
  if (s) said.textContent = s.answered ? `A new commit came after ${s.who || "a teammate"}'s ${s.n === 1 ? "note" : `${s.n} notes`}. ${s.note ?? "Read it again."}` : `${s.who || "A teammate"} sent ${s.n === 1 ? "a note" : `${s.n} notes`}. No new commit yet.`;
  bar.append(count, list, go, whole, said); draw();
  return {
    bar, edit, has: (path) => r.read.includes(path), total: (n) => { files = n; draw(); },
    read: (path, on = true) => { r.read = r.read.filter((p) => p !== path); if (on) r.read.push(path); draw(); },
  };
}
