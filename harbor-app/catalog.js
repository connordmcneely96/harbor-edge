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

export function createCatalog({ api, apex, $ }) {
  let entries = null, loading = false;
  const draw = () => {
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
    $("catalog-status").textContent = "Loading…";
    try {
      let res = await fetchIt();
      if (res.status === 401 && apex && (await mintSession(apex))) res = await fetchIt();
      if (res.status === 401) { $("catalog-status").textContent = "Signed out. Sign in through Rowboat, then come back."; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      entries = (await res.json()).entries;
      draw();
    } catch {
      $("catalog-status").textContent = "Couldn't load the catalog. Try again in a moment.";
    } finally { loading = false; }
  }
  return {
    init() { $("catalog-search").addEventListener("input", draw); },
    open() { if (entries) draw(); load(); }, // always ask again: an approval may have changed since
    close() {},
  };
}
