// Every sprint in the plans (runway 293 / 649K): the Harbor MVP, the Nexus Prime MVP, what comes after, the master plan
// and the work beside them. Reads GET <org host>/api/v1/sprints (signed-in people only). Titles and links come from
// plans and other people's pages: everything goes in through textContent, never as HTML.

import { mintSession } from "./session.js";
import { PILES, bar, freshness, projectRow } from "./progress.js";
import { buzz, toast } from "./pwa.js";
import { NOT_SAVED, greyOut } from "./offline.js";

const STATUS = { done: "Done", built: "Built", part: "Part built", review: "In review", building: "Building", todo: "To do", hold: "On hold", skip: "Set aside" };
const BUILD = { ready: "Queued", building: "Building", waiting: "Filed", merged: "Merged", closed: "Closed" };
const LIVE = ["building", "ready", "waiting"];

/** The one word shown beside a sprint: what GitHub and people say now (states), else an open build, an approval, the plan. */
export function stateOf(s, builds, approved, states) {
  const now = states?.[s.id] ?? s.status;
  if (["done", "built", "review", "building"].includes(now)) return { code: now, label: STATUS[now] };
  const open = (builds?.[s.id] ?? []).find((b) => LIVE.includes(b.state));
  if (open) return { code: "building", label: BUILD[open.state] };
  if (approved?.[s.id]) return { code: "approved", label: "Approved" };
  return { code: STATUS[now] ? now : "todo", label: STATUS[now] ?? "To do" };
}

/** Which of the four piles a state belongs to; none for work the plan set aside. */
export function pileOf(state) {
  return state === "done" || state === "built" ? state : state === "skip" ? null : ["part", "review", "building"].includes(state) ? "doing" : "left";
}
export function tallyOf(sprints, states) {
  const t = { done: 0, built: 0, doing: 0, left: 0, total: 0 };
  for (const s of sprints) { const p = pileOf(states?.[s.id] ?? s.status); if (p) { t[p]++; t.total++; } }
  return t;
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
      const now = data.states?.[s.id] ?? s.status;
      if (show === "open" && (now === "done" || now === "skip")) continue;
      if (PILES.some(([k]) => k === show) && pileOf(now) !== show) continue;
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
  list("Pull requests", (data.pulls?.[s.id] ?? []).map((p) => link(p.url, `${p.repo.split("/").pop()} #${p.number} ${p.state === "open" ? "in review" : "merged"}`)));
  if (data.builds === null || data.pulls === null) box.append(el("p", "hint", "Builds: unknown. GitHub could not be read."));
  list("Where it came from", (s.sources ?? []).map(([id, title, url]) => link(url, `${id}: ${title}`)));
  if (s.reread) box.append(el("p", "hint", `Before it is built, ${s.reread} of its links get read again in full.`));
  const yes = data.approved?.[s.id], open = builds.some((b) => LIVE.includes(b.state));
  const now = data.states?.[s.id] ?? s.status, seen = data.confirmed?.[s.id];
  // What a person can do here: say a built one works, take that back, or approve what is left.
  const auto = data.rule === "live", bad = data.broken?.[s.id];
  if (now === "built" && auto && !bad && data.live) box.append(el("p", "hint", "Merged, not live yet. It turns to done by itself after the next deploy."));
  const can = now === "built" && bad ? ["seen", "It works now", `${bad.by} said it doesn't work.`]
    : now === "built" && auto && data.live ? null
    : now === "done" && auto && s.status !== "done" ? ["broken", "It doesn't work", seen ? `${seen.by} saw it work.` : "Done by itself: merged and live."]
    : now === "built" ? ["seen", "I saw it work", "Try it first. This marks it done."]
    : seen && s.status !== "done" ? ["unseen", "Take back", `${seen.by} saw it work.`]
    : now === "done" || now === "skip" || open ? null
    : yes ? ["undo", "Take back", `Approved by ${yes.by}. Waiting for Claude to file the build.`] : ["approve", "Approve", ""];
  if (can) {
    const [action, label, text] = can;
    const btn = el("button", `catalog-btn ${action === "approve" || action === "seen" ? "on" : "off"}`, label); btn.type = "button";
    if (action === "approve") btn.dataset.act = "spending"; // approving starts a build, which costs money: it needs a connection
    const say = el("p", "hint", text); say.setAttribute("role", "status");
    btn.addEventListener("click", async () => {
      if (btn.disabled) return; // no double send
      btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "Working…";
      const r = await act(s.id, action).catch(() => ({ ok: false, text: "Couldn't reach Harbor. Nothing changed. Try again in a moment." }));
      if (!r.ok) { btn.disabled = false; btn.setAttribute("aria-busy", "false"); btn.textContent = label; say.textContent = r.text; }
    });
    const bar = el("div", "catalog-actions"); bar.append(btn); box.append(bar, say);
  }
  return box;
}

export function createSprints({ api, apex, $, sheet, offline = null, off = () => false }) {
  let data = null, loading = false, group = "harbor", show = "open", savedAge = "";
  const opened = new Set(); let showing = null;

  function row(s) {
    const b = el("button", "sp-row"), st = stateOf(s, data.builds, data.approved, data.states);
    const id = /^[0-9a-f]{8}$|^[a-z]+\w*-[a-z]+$/.test(s.id) ? "" : s.id; // the tracker's own keys say nothing to a person
    b.type = "button"; b.setAttribute("aria-haspopup", "dialog");
    b.append(el("span", "sp-id", id), el("span", "sp-title", s.title), el("span", `sp-state ${st.code}`, st.label));
    b.addEventListener("click", () => show1(s));
    return b;
  }

  /** One sprint, in the sheet: its state and title, then everything the plan holds about it. */
  function content(s) {
    const st = stateOf(s, data.builds, data.approved, data.states), top = el("div", "sp-top");
    top.append(el("p", "sp-name", s.title), el("span", `sp-state ${st.code}`, st.label));
    const box = el("div"); box.append(top, sprintBody(s, data, act)); greyOut(box, off()); return box;
  }
  function show1(s) {
    if (!sheet) return;
    showing = s;
    sheet.open(/^\d/.test(s.id) && !/^[0-9a-f]{8}$/.test(s.id) ? `Sprint ${s.id}` : "Sprint", content(s), { closed: () => { showing = null; } });
  }
  const refresh = () => { if (showing && sheet.isOpen) sheet.fill(content(data.sprints.find((x) => x.id === showing.id && x.group === showing.group) ?? showing)); };

  function draw() {
    const list = $("sprints-list"); list.replaceChildren();
    const projects = $("sprints-groups"), piles = $("sprints-piles"); projects.replaceChildren(); piles.replaceChildren();
    if (!data) return;
    const query = $("sprints-search").value.trim(), across = !!query || show === "approved";
    const mine = (key) => tallyOf(data.sprints.filter((s) => s.group === key), data.states);
    for (const [key, name] of data.groups) {
      const b = el("button", "proj-btn"); b.type = "button";
      b.setAttribute("aria-pressed", String(key === group && !across));
      b.append(projectRow({ name, ...mine(key) }, { numbers: false }));
      b.addEventListener("click", () => { group = key; if (show === "approved") show = "open"; $("sprints-search").value = ""; draw(); });
      projects.append(b);
    }
    const t = mine(group);
    for (const [k, name, why] of PILES) {
      const b = el("button", "pile"); b.type = "button"; b.title = why;
      b.setAttribute("aria-pressed", String(show === k && !query));
      b.append(el("b", "", t[k]), el("i", `key p-${k}`), el("span", "", name));
      b.addEventListener("click", () => { show = show === k ? "open" : k; $("sprints-search").value = ""; draw(); });
      piles.append(b);
    }
    for (const b of $("sprints-show").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.show === show && !query));
    const sections = pickSprints(data, { group, show, query });
    const n = sections.reduce((t, x) => t + x.sprints.length, 0);
    for (const { section, sprints } of sections) {
      const sec = el("details", "glass sp-sec"), sum = el("summary");
      const all = across ? sprints : data.sprints.filter((s) => s.group === group && s.section === section), t2 = tallyOf(all, data.states);
      const top = el("span", "sec-top"); top.append(el("span", "sec-name", section.replace(/^[A-Z] · /, "")), el("span", "sp-count", t2.total ? `${t2.done + t2.built} of ${t2.total} built` : "set aside"));
      sum.append(top, bar(t2, section));
      sec.append(sum);
      const key = `${group}|${section}`;
      const fill = () => { if (sec.open && sec.childElementCount === 1) sec.append(...sprints.map(row)); }; // rows are made only when opened
      sec.addEventListener("toggle", () => { if (sec.open) opened.add(key); else opened.delete(key); fill(); });
      if (opened.has(key) || n <= 25) { sec.open = true; fill(); }
      list.append(sec);
    }
    $("sprints-status").textContent = `${n ? `${n} sprint${n === 1 ? "" : "s"}` : show === "approved" && !query ? "Nothing approved yet." : "Nothing matches."}${n ? ` shown of ${data.sprints.length}. ${data.at ? freshness({ at: data.at, github: data.builds !== null && data.pulls !== null }) : `Plans as of ${data.asOf}`}.` : ""}`.replace("..", ".") + (savedAge ? ` Saved ${savedAge}. No signal.` : "");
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
    if (["seen", "unseen", "broken"].includes(action)) { await load(true); buzz(15); toast(body.text || "Saved."); return { ok: true, text: body.text }; } // the server's count is the record
    data.approved = { ...data.approved };
    if (action === "approve" && body.approval) data.approved[id] = body.approval; else delete data.approved[id];
    const y = scrollY; draw(); refresh(); scrollTo(0, y); buzz(15); toast(body.text || "Saved.");
    return { ok: true, text: body.text };
  }

  /** No signal and no map on screen: the copy with its time, or the words that say there is none. Never an empty list. */
  async function fromCopy() {
    const r = offline?.working ? await offline.read("map:sprints") : null, say = $("sprints-status");
    if (r?.state === "saved" && Array.isArray(r.data?.sprints) && Array.isArray(r.data?.groups)) {
      data = r.data; savedAge = r.age; draw();
    } else say.textContent = r?.state === "none" ? `${NOT_SAVED}. Check the connection.` : r?.state === "unreadable" ? "Can't read what is saved on this phone. Check the connection." : "Harbor can't read the sprint list right now. Try again in a moment.";
  }

  async function load(again) {
    if (loading && !again) return;
    loading = true;
    if (!data) $("sprints-status").textContent = "Loading…";
    try {
      const get = () => fetch(`${api}/api/v1/sprints`, { credentials: "include", headers: { accept: "application/json" } });
      let res = await get();
      if (res.status === 401 && apex && (await mintSession(apex))) res = await get();
      if (res.status === 401) { $("sprints-status").textContent = "Signed out. Sign in through Rowboat, then come back."; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json(); savedAge = "";
      const y = scrollY; draw(); refresh(); scrollTo(0, y);
      if (offline?.working && offline.person) offline.keep([{ id: "map:sprints", kind: "map", owner: offline.person, private: false, data }]); // the plan is the team's, not one person's
    } catch {
      if (!data) await fromCopy();
      else if (savedAge) $("sprints-status").textContent = `Saved ${savedAge}. No signal.`;
    } finally { loading = false; }
  }

  return {
    get data() { return data; },
    ready: () => load(),
    show: show1,
    init() {
      $("sprints-search").addEventListener("input", draw);
      $("sprints-show").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { show = b.dataset.show; $("sprints-search").value = ""; draw(); } });
    },
    open() { if (data) draw(); load(); },
    close() {},
  };
}
