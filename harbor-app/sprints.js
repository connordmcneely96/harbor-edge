// Every sprint in the plans (runway 293 / 649K): the Harbor MVP, the Nexus Prime MVP, what comes after, the master plan
// and the work beside them. Reads GET <org host>/api/v1/sprints (signed-in people only). Titles and links come from
// plans and other people's pages: everything goes in through textContent, never as HTML.

import { mintSession } from "./session.js";

const STATUS = { done: "Done", part: "Part built", todo: "To do", hold: "On hold", skip: "Set aside" };
const BUILD = { ready: "Queued", building: "Building", waiting: "Filed", merged: "Merged", closed: "Closed" };
const LIVE = ["building", "ready", "waiting"];

/** The one word shown beside a sprint: an open build beats an approval, which beats the plan's own status. */
export function stateOf(s, builds, approved) {
  const open = (builds?.[s.id] ?? []).find((b) => LIVE.includes(b.state));
  if (open && s.status !== "done") return { code: "building", label: BUILD[open.state] };
  if (approved?.[s.id]) return { code: "approved", label: "Approved" };
  return { code: STATUS[s.status] ? s.status : "todo", label: STATUS[s.status] ?? "To do" };
}

/** Sprints for one plan, one filter and one search, by section in the plan's own order. A search looks through every plan. */
export function pickSprints(data, { group, show, query }) {
  const words = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const number = words.length === 1 && /^#?\d+[a-z]?$/.test(words[0]) ? words[0].replace("#", "") : null;
  const out = new Map();
  for (const s of data?.sprints ?? []) {
    if (words.length) {
      if (number ? s.id.toLowerCase() !== number : !words.every((w) => `${s.id} ${s.ref ?? ""} ${s.title} ${s.what ?? ""} ${s.section} ${(s.todo ?? []).join(" ")}`.toLowerCase().includes(w))) continue;
    } else {
      if (s.group !== group && show !== "approved") continue;
      if (show === "open" && (s.status === "done" || s.status === "skip")) continue;
      if (show === "atlas" && !s.atlas) continue;
      if (show === "approved" && !data.approved?.[s.id]) continue;
    }
    const name = (data.groups ?? []).find((g) => g[0] === s.group)?.[1] ?? "";
    const key = words.length || show === "approved" ? `${name}: ${s.section}` : s.section;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(s);
  }
  return [...out.entries()].map(([section, sprints]) => ({ section, sprints }));
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
function link(href, text) {
  const a = el("a", "", text);
  if (/^https:\/\//.test(href)) { a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; }
  return a;
}

/** What opens under a sprint: what it is, its action items, its proof, its links, its builds and the approve button. */
export function sprintBody(s, data, act) {
  const box = el("div", "sp-body");
  const facts = [s.who, s.ref === "proposed" ? "proposed, no ID yet" : s.ref, s.when, s.value].filter(Boolean).join(" · ");
  if (facts) box.append(el("p", "hint", facts));
  if (s.what) box.append(el("p", "", s.what));
  if (s.note) box.append(el("p", "", s.note));
  const list = (title, items, tag = "ul") => {
    if (!items.length) return;
    const l = el(tag); for (const i of items) { const li = el("li"); if (typeof i === "string") li.textContent = i; else li.append(i); l.append(li); }
    box.append(el("h4", "", title), l);
  };
  list("Action items", s.todo ?? [], "ol");
  if (s.proof) box.append(el("h4", "", "Done when"), el("p", "", cap(s.proof)));
  if (s.look) box.append(el("h4", "", "Look at first"), el("p", "", s.look));
  const builds = data.builds?.[s.id] ?? [];
  list("Builds", builds.map((b) => link(b.url, `#${b.number} ${BUILD[b.state] ?? b.state}`)));
  if (data.builds === null) box.append(el("p", "hint", "Builds: unknown. GitHub could not be read."));
  list("Where it came from", (s.sources ?? []).map(([id, title, url]) => link(url, `${id}: ${title}`)));
  if (s.reread) box.append(el("p", "hint", `Before it is built, ${s.reread} of its links get read again in full.`));
  const yes = data.approved?.[s.id], open = builds.some((b) => LIVE.includes(b.state));
  if (s.status !== "done" && s.status !== "skip" && !open) {
    const btn = el("button", `catalog-btn ${yes ? "off" : "on"}`, yes ? "Take back" : "Approve"); btn.type = "button";
    const say = el("p", "hint", yes ? `Approved by ${yes.by}. Waiting for Claude to file the build.` : ""); say.setAttribute("role", "status");
    btn.addEventListener("click", async () => {
      if (btn.disabled) return; // no double send
      btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "Working…";
      const r = await act(s.id, yes ? "undo" : "approve").catch(() => ({ ok: false, text: "Couldn't reach Harbor. Nothing changed. Try again in a moment." }));
      if (!r.ok) { btn.disabled = false; btn.setAttribute("aria-busy", "false"); btn.textContent = yes ? "Take back" : "Approve"; say.textContent = r.text; }
    });
    const bar = el("div", "catalog-actions"); bar.append(btn); box.append(bar, say);
  }
  return box;
}

export function createSprints({ api, apex, $ }) {
  let data = null, loading = false, group = "harbor", show = "open";
  const opened = new Set(), openRows = new Set();

  function row(s) {
    const d = el("details", "sp-row"), sum = el("summary"), st = stateOf(s, data.builds, data.approved);
    const id = /^[0-9a-f]{8}$|^[a-z]+\w*-[a-z]+$/.test(s.id) ? "" : s.id; // the tracker's own keys say nothing to a person
    sum.append(el("span", "sp-id", id), el("span", "sp-title", s.title), el("span", `sp-state ${st.code}`, st.label));
    d.append(sum);
    const fill = () => { if (d.open && d.childElementCount === 1) d.append(sprintBody(s, data, act)); };
    d.addEventListener("toggle", () => { if (d.open) openRows.add(s.id); else openRows.delete(s.id); fill(); });
    if (openRows.has(s.id)) { d.open = true; fill(); }
    return d;
  }

  function draw() {
    const list = $("sprints-list"); list.replaceChildren();
    const chips = $("sprints-groups"); chips.replaceChildren();
    if (!data) return;
    const query = $("sprints-search").value.trim();
    for (const [key, name] of data.groups) {
      const b = el("button", "chip", name); b.type = "button"; b.setAttribute("aria-pressed", String(key === group && !query && show !== "approved"));
      b.addEventListener("click", () => { group = key; if (show === "approved") show = "open"; $("sprints-search").value = ""; draw(); });
      chips.append(b);
    }
    for (const b of $("sprints-show").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.show === show && !query));
    const sections = pickSprints(data, { group, show, query });
    const n = sections.reduce((t, x) => t + x.sprints.length, 0);
    for (const { section, sprints } of sections) {
      const sec = el("details", "glass sp-sec"), sum = el("summary");
      sum.append(el("span", "", section), el("span", "sp-count", sprints.length));
      sec.append(sum);
      const key = `${group}|${section}`;
      const fill = () => { if (sec.open && sec.childElementCount === 1) sec.append(...sprints.map(row)); }; // rows are made only when opened
      sec.addEventListener("toggle", () => { if (sec.open) opened.add(key); else opened.delete(key); fill(); });
      if (opened.has(key) || n <= 25) { sec.open = true; fill(); }
      list.append(sec);
    }
    $("sprints-status").textContent = `${n ? `${n} sprint${n === 1 ? "" : "s"}` : show === "approved" && !query ? "Nothing approved yet." : "Nothing matches."}${n ? ` of ${data.sprints.length}. Plans as of ${data.asOf}.` : ""}`;
  }

  async function act(id, action) {
    const go = () => fetch(`${api}/api/v1/sprints/approve`, {
      method: "POST", credentials: "include", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ id, action }),
    });
    let res = await go();
    if (res.status === 401 && apex && (await mintSession(apex))) res = await go();
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) return { ok: false, text: "Signed out. Sign in through Rowboat, then come back." };
    if (!res.ok || body.ok !== true) return { ok: false, text: String(body.text ?? body.error ?? `Refused (HTTP ${res.status}).`) };
    data.approved = { ...data.approved };
    if (action === "approve" && body.approval) data.approved[id] = body.approval; else delete data.approved[id];
    const y = scrollY; draw(); scrollTo(0, y);
    return { ok: true, text: body.text };
  }

  async function load() {
    if (loading) return;
    loading = true;
    if (!data) $("sprints-status").textContent = "Loading…";
    try {
      const get = () => fetch(`${api}/api/v1/sprints`, { credentials: "include", headers: { accept: "application/json" } });
      let res = await get();
      if (res.status === 401 && apex && (await mintSession(apex))) res = await get();
      if (res.status === 401) { $("sprints-status").textContent = "Signed out. Sign in through Rowboat, then come back."; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
      const y = scrollY; draw(); scrollTo(0, y);
    } catch {
      if (!data) $("sprints-status").textContent = "Harbor can't read the sprint list right now. Try again in a moment.";
    } finally { loading = false; }
  }

  return {
    init() {
      $("sprints-search").addEventListener("input", draw);
      $("sprints-show").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { show = b.dataset.show; $("sprints-search").value = ""; draw(); } });
    },
    open() { if (data) draw(); load(); },
    close() {},
  };
}
