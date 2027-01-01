// Harbor tool catalog (runway 255 / 647Y, first slice, read only): every tool Harbor has today.
// Reads GET <org host>/api/v1/catalog (signed-in members only). Descriptions are other people's text:
// everything goes in through textContent, never as HTML.

import { mintSession } from "./session.js";

export const KINDS = [["mcp", "MCP servers"], ["skill", "Skills"], ["agent", "Agents"]];

/** Entries matching a search (name, maker, description, what it can do, state), grouped by kind in a fixed order. */
export function groupEntries(entries, query) {
  const q = String(query || "").trim().toLowerCase();
  const hit = (e) => !q || [e.name, e.maker, e.description, e.can, e.pays, e.license, e.state?.label].some((v) => String(v ?? "").toLowerCase().includes(q));
  const list = Array.isArray(entries) ? entries : [];
  return KINDS.map(([kind, title]) => ({ kind, title, entries: list.filter((e) => e.kind === kind && hit(e)) })).filter((g) => g.entries.length);
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

/** The switch for an MCP server: Check first, Turn on only after a check (it sends back the fingerprint shown), Turn off at once.
 *  `send(action, fingerprint)` resolves to {ok, text, fingerprint}; everything is drawn with textContent. */
export function switchPanel(e, send, done) {
  const box = el("div", "catalog-switch");
  const out = el("pre", "catalog-answer"); out.hidden = true;
  const bar = el("div", "catalog-actions");
  const mk = (label, cls) => { const b = el("button", `catalog-btn ${cls}`, label); b.type = "button"; return b; };
  const check = mk("Check", "check"), on = mk("Turn on", "on"), off = mk("Turn off", "off");
  let shown = null, busy = false;
  const paint = () => {
    on.hidden = !shown; // Turn on appears only after a check
    off.hidden = !e.on; // approved, even if it isn't answering right now
    for (const b of [check, on, off]) { b.disabled = busy; b.setAttribute("aria-busy", String(busy)); }
  };
  async function go(action, btn, label) {
    if (busy) return; // no double send
    busy = true; btn.textContent = "Working…"; paint();
    try {
      const r = await send(action, action === "on" ? shown : undefined);
      out.textContent = r.text || ""; out.hidden = !r.text;
      shown = r.fingerprint || null;
      if (action !== "check" && r.ok) { shown = null; done(r.text); }
    } catch { out.textContent = "Couldn't reach Harbor. Nothing changed. Try again in a moment."; out.hidden = false; }
    finally { busy = false; btn.textContent = label; paint(); }
  }
  check.addEventListener("click", () => go("check", check, "Check"));
  on.addEventListener("click", () => go("on", on, "Turn on"));
  off.addEventListener("click", () => go("off", off, "Turn off"));
  bar.append(check, on, off); box.append(bar, out); paint();
  return box;
}

export function card(e, send, done) {
  const c = el("article", "glass catalog-card");
  c.append(el("h3", "", e.name));
  if (e.description && e.description !== "Not recorded") c.append(el("p", "", e.description));
  const st = el("span", `catalog-state ${String(e.state?.code ?? "").replace(/[^a-z-]/g, "")}`, e.state?.label ?? "Not recorded");
  c.append(st);
  const dl = el("dl");
  for (const [k, v] of [["Maker", e.maker], ["License", e.license], ["Can", e.can], ["Pays", e.pays]]) dl.append(el("dt", "", k), el("dd", "", v));
  c.append(dl);
  if (e.kind === "mcp" && e.switch && send) c.append(switchPanel(e, send, done || (() => {}))); // skills and agents stay read-only
  return c;
}

// ---- AI models (runway 315): a file that ships with the app, built by scripts/build-ai-models.py from the open models.dev
// database plus our own picks. It holds no team data, so it also opens with no signal.

const MAX_SHOWN = 40;
/** "$0.15 in, $0.60 out for 1M tokens, at Fireworks". No price on record is said, never shown as free. */
export function priceWords(p) {
  if (!p || !Number.isFinite(p.in) || !Number.isFinite(p.out)) return "No price on record";
  const usd = (n) => `$${n < 1 ? String(Number(n.toFixed(3))).replace(/^(0\.\d)$/, "$10") : n.toFixed(2)}`;
  return `From ${usd(p.in)} in and ${usd(p.out)} out for 1M tokens, at ${p.at}${p.varies ? ". More at busy hours or for long text" : ""}`;
}
export const openWords = (m) => (m.open ? `Open. ${m.license || "Licence not recorded"}` : "Closed: runs only at its maker and its partners");
const size = (n) => (Number.isFinite(n) ? (n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : `${Math.round(n / 1000)}K`) : null);

/** The file, checked. Null when it isn't the list, so the screen says so instead of showing half of one. */
export function readAi(d) {
  const ok = d?.v === 1 && Array.isArray(d.models) && d.models.length && Array.isArray(d.picks) && Array.isArray(d.places) && d.source?.asOf;
  return ok ? d : null;
}
/** What to draw: our picks and the places with no search; with one, every model that matches too. */
export function findAi(d, query) {
  const q = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...v) => { const t = v.join(" ").toLowerCase(); return q.every((w) => t.includes(w)); };
  const byId = new Map(d.models.map((m) => [m.id, m]));
  const text = (m) => [m.name, m.maker, m.kind, m.about, m.license, m.open ? "open" : "closed"];
  const picks = d.picks.map((p) => ({ ...p, model: byId.get(p.id) })).filter((p) => p.model && hit(p.job, p.level, p.why, p.needs, ...text(p.model)));
  const places = d.places.filter((p) => hit(p.name, p.cost, p.good, p.private, p.catch, p.limit));
  const picked = new Set(d.picks.map((p) => p.id));
  const models = q.length ? d.models.filter((m) => !picked.has(m.id) && hit(...text(m))).sort((a, b) => String(b.released).localeCompare(String(a.released))) : [];
  return { picks, places, models };
}
function aiCard(title, state, text, rows, link) {
  const c = el("article", "glass catalog-card");
  c.append(el("h3", "", title));
  if (text) c.append(el("p", "", text));
  if (state) c.append(el("span", `catalog-state${/^start here$/i.test(state) ? " approved" : ""}`, state));
  const dl = el("dl");
  for (const [k, v] of rows) if (v) dl.append(el("dt", "", k), el("dd", "", v));
  c.append(dl);
  if (link && /^https:\/\//.test(link)) { const a = el("a", "catalog-source", "Where this comes from"); a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer"; c.append(a); }
  return c;
}
const modelRows = (m) => [["Maker", m.maker], ["Use", openWords(m)], ["Price", priceWords(m.price)], ["Reads at once", size(m.context) && `${size(m.context)} tokens`], ["Released", m.released]];
export function drawAi(list, d, query) {
  const { picks, places, models } = findAi(d, query);
  const group = (title, hint, cards) => {
    if (!cards.length) return;
    const sec = el("section", "catalog-group"); sec.append(el("h2", "", title)); if (hint) sec.append(el("p", "hint", hint)); sec.append(...cards); list.append(sec);
  };
  for (const job of [...new Set(picks.map((p) => p.job))]) {
    group(job, "", picks.filter((p) => p.job === job).map((p) => aiCard(p.model.name, p.level, p.why, [["Tried here", p.tried], ["Needs", p.needs], ...modelRows(p.model)])));
  }
  group(`Where to run them (${places.length})`, "", places.map((p) => aiCard(p.name, p.cost, p.good, [["Limit", p.limit], ["Private", p.private], ["Catch", p.catch]], p.source)));
  group(`More models (${models.length})`, models.length > MAX_SHOWN ? `The newest ${MAX_SHOWN} are shown. Add a word to narrow it.` : "", models.slice(0, MAX_SHOWN).map((m) => aiCard(m.name, "", m.about, modelRows(m))));
  return picks.length + places.length + models.length;
}

export function createCatalog({ api, apex, $ }) {
  let entries = null, loading = false, tab = "tools", ai = null, aiError = false;
  const drawModels = () => {
    const list = $("catalog-list"), status = $("catalog-status"); list.replaceChildren();
    if (!ai) { status.textContent = aiError ? "Couldn't read the AI list. Try again in a moment." : "Loading…"; return; }
    const n = drawAi(list, ai, $("catalog-search").value);
    status.textContent = n ? `${ai.models.length.toLocaleString("en-US")} models on record. Search to see them all. Facts from ${ai.source.name}, ${ai.source.asOf}; our picks read ${ai.picksReadAt}.` : "Nothing matches.";
  };
  async function loadModels() {
    if (ai) return;
    aiError = false;
    try { const r = await fetch("/harbor/ai-models.json"); ai = r.ok ? readAi(await r.json()) : null; } catch { ai = null; }
    aiError = !ai;
    if (tab === "models") drawModels();
  }
  const show = (next) => {
    tab = next;
    for (const b of $("catalog-tabs").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.show === tab));
    $("catalog-hint").textContent = tab === "models" ? "AI models your agents can use: what we'd pick, what it costs and where to run it. Nothing is turned on from here." : "Every tool Harbor has today. Tool servers can be checked, turned on (admins only) and turned off here.";
    $("catalog-search").placeholder = tab === "models" ? "Search by name, maker, job or \"open\"" : "Search by name, maker or what it does";
    draw(); if (tab === "models") loadModels();
  };
  const draw = () => {
    if (tab === "models") return drawModels();
    const list = $("catalog-list"); list.replaceChildren();
    const groups = groupEntries(entries, $("catalog-search").value);
    for (const g of groups) {
      const sec = el("section", "catalog-group");
      sec.append(el("h2", "", `${g.title} (${g.entries.length})`));
      for (const e of g.entries) sec.append(card(e, e.kind === "mcp" ? (action, fingerprint) => post(e.name, action, fingerprint) : null, async (text) => { await load(); $("catalog-status").textContent = text || ""; }));
      list.append(sec);
    }
    $("catalog-status").textContent = !entries ? "" : groups.length ? "" : "Nothing matches.";
  };
  const fetchIt = () => fetch(`${api}/api/v1/catalog`, { credentials: "include", headers: { accept: "application/json" } });
  async function post(server, action, fingerprint) {
    const go = () => fetch(`${api}/api/v1/catalog/switch`, {
      method: "POST", credentials: "include", headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ server, action, ...(fingerprint ? { fingerprint } : {}) }),
    });
    let res = await go();
    if (res.status === 401 && apex && (await mintSession(apex))) res = await go();
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) return { ok: false, text: "Signed out. Sign in through Rowboat, then come back." };
    return { ok: res.ok && body.ok === true, text: String(body.text ?? body.error ?? `Refused (HTTP ${res.status}).`), fingerprint: typeof body.fingerprint === "string" ? body.fingerprint : null };
  }
  async function load() {
    if (loading) return;
    loading = true;
    const say = (t) => { if (tab === "tools") $("catalog-status").textContent = t; }; // the AI list has its own line
    say("Loading…");
    try {
      let res = await fetchIt();
      if (res.status === 401 && apex && (await mintSession(apex))) res = await fetchIt();
      if (res.status === 401) { say("Signed out. Sign in through Rowboat, then come back."); return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      entries = (await res.json()).entries;
      draw();
    } catch {
      say("Couldn't load the catalog. Try again in a moment.");
    } finally { loading = false; }
  }
  return {
    init() {
      $("catalog-search").addEventListener("input", draw);
      for (const b of $("catalog-tabs").querySelectorAll("button")) b.addEventListener("click", () => show(b.dataset.show));
    },
    open() { if (entries) draw(); load(); }, // always ask again: an approval may have changed since
    close() {},
  };
}
