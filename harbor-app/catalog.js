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

export function card(e) {
  const c = el("article", "glass catalog-card");
  c.append(el("h3", "", e.name));
  if (e.description && e.description !== "Not recorded") c.append(el("p", "", e.description));
  const st = el("span", `catalog-state ${String(e.state?.code ?? "").replace(/[^a-z-]/g, "")}`, e.state?.label ?? "Not recorded");
  c.append(st);
  const dl = el("dl");
  for (const [k, v] of [["Maker", e.maker], ["License", e.license], ["Can", e.can], ["Pays", e.pays]]) dl.append(el("dt", "", k), el("dd", "", v));
  c.append(dl);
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
      for (const e of g.entries) sec.append(card(e));
      list.append(sec);
    }
    $("catalog-status").textContent = !entries ? "" : groups.length ? "" : "Nothing matches.";
  };
  const fetchIt = () => fetch(`${api}/api/v1/catalog`, { credentials: "include", headers: { accept: "application/json" } });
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
