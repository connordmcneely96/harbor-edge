// Builders (runway 320, part 1): every AI that can build, and a way to give an order to one. Part of the Agents tab, not a tab of its own.
// Reads GET <org host>/api/v1/agents/builders; a tap posts to the same address. People only. Harbor sends nothing to a browser builder:
// the person copies the message and opens its page. Every word from the server goes in as text, never as HTML.
// Three answers stay apart: "could not read", "not on record", and a real number (which may be 0 when it was read).

import { mintSession } from "./session.js";
import { el } from "./progress.js";
import { buzz } from "./pwa.js";

const TAG = { proven: ["Proven", "merged"], trial: ["On trial", "open"], untried: ["Not tried", "closed"] };
/** Rows in order: proven, then on trial, then the browser ones. `null` = the server sent nothing usable. */
export function builderRows(view) {
  if (!view || !Array.isArray(view.builders)) return null;
  return view.builders.filter((b) => b && typeof b.id === "string" && typeof b.name === "string").map((b) => ({
    id: b.id, kind: b.kind, name: b.name, tag: (TAG[b.state] ?? ["", ""])[0], tagClass: (TAG[b.state] ?? ["", ""])[1],
    meta: [String(b.cost ?? "not on record"), b.kind === "seat" ? String(b.stateText ?? "") : "", `Orders: ${b.count?.text ?? "not on record"}`].filter(Boolean),
    warn: b.count?.tone === "blocked", page: typeof b.page === "string" && /^https:\/\//.test(b.page) ? b.page : null,
  }));
}
/** The orders to pick from for one builder. `"could not read"` is kept apart from an empty list. */
export function ordersFor(view, kind) {
  if (view?.orders === "could not read" || !Array.isArray(view?.orders)) return null;
  return view.orders.filter((o) => (kind === "free" ? o.free : o.browser)).map((o) => ({ number: o.number, title: String(o.title ?? "") }));
}
/** The orders Harbor holds for browser builders, so "Take it back" can be offered. */
export const givenList = (view) => (Array.isArray(view?.given) ? view.given.filter((n) => Number.isInteger(n)) : []);

export function createBuilders({ api, apex, $, sheet }) {
  let view = null, state = "idle", at = 0;
  const post = async (body) => {
    const go = () => fetch(`${api}/api/v1/agents/builders`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let r = await go(); if (r.status === 401 && apex && (await mintSession(apex))) r = await go();
    const j = await r.json().catch(() => null); return { ok: r.ok && j?.ok !== false, text: j?.text ?? j?.error ?? `Harbor answered ${r.status}.`, message: j?.message ?? null };
  };
  const fetchView = async () => {
    const get = () => fetch(`${api}/api/v1/agents/builders`, { credentials: "include", headers: { accept: "application/json" } });
    let r = await get(); if (r.status === 401 && apex && (await mintSession(apex))) r = await get();
    if (!r.ok) throw new Error("no answer"); return r.json();
  };
  const copy = async (text, area) => {
    try { await navigator.clipboard.writeText(text); return true; } catch { try { area.select(); return document.execCommand("copy"); } catch { return false; } }
  };

  function pick(b) {
    const box = el("div", "run builder-sheet"), said = el("p", "hint"); said.setAttribute("role", "status");
    const choices = ordersFor(view, b.kind === "free" ? "free" : "browser");
    box.append(el("p", "hint", b.kind === "free" ? `${b.name} builds on GitHub's computers. Tick an order, then confirm: Harbor adds its label and its build starts.` : `${b.name} builds in its own page. Tick the orders, copy the message, and paste it there. Harbor sends nothing to it.`));
    if (choices === null) box.append(el("p", "hint blocked", "Harbor could not read the open orders. That is not the same as none."));
    else if (!choices.length) box.append(el("p", "hint", b.kind === "free" ? "Nothing found that it may take: it needs new files only, and no ready, building or open: label." : "Nothing found that is free to give."));
    const ticks = [], list = el("ul", "pick-list");
    for (const o of choices ?? []) {
      const li = el("li"), lab = el("label", "pick-row"), cb = el("input"); cb.type = "checkbox"; cb.value = String(o.number); ticks.push(cb);
      lab.append(cb, el("span", "", ` #${o.number} ${o.title}`)); li.append(lab); list.append(li);
    }
    box.append(list);
    const area = el("textarea"); area.readOnly = true; area.rows = 6; area.hidden = true; area.setAttribute("aria-label", `Message for ${b.name}`);
    const go = el("button", "btn-signal", b.kind === "free" ? "Give it" : "Give and show the message"); go.type = "button"; go.disabled = true;
    const chosen = () => ticks.filter((c) => c.checked).map((c) => Number(c.value));
    let sure = 0;
    const label = b.kind === "free" ? "Give it" : "Give and show the message";
    for (const c of ticks) c.addEventListener("change", () => { go.disabled = !chosen().length; sure = 0; go.textContent = label; }); // a changed choice is asked again
    go.addEventListener("click", async () => {
      const n = chosen(); if (!n.length) return;
      if (b.kind === "free" && Date.now() - sure > 5000) { sure = Date.now(); go.textContent = `Tap again to give ${n.length === 1 ? "it" : "them"} to ${b.name}`; return; } // one tap picks, a second confirms
      go.disabled = true; go.textContent = "Giving…";
      const a = await post({ action: "give", builder: b.id, numbers: n }).catch(() => ({ ok: false, text: "No connection. Nothing was given." }));
      said.textContent = a.text; go.textContent = label; sure = 0;
      if (a.ok) for (const c of ticks) if (c.checked) { c.checked = false; c.disabled = true; } // given: not offered twice
      go.disabled = !chosen().length;
      if (a.message) {
        area.value = a.message; area.hidden = false; copyBtn.hidden = false; link.hidden = !b.page; box.append(area);
      }
      if (a.ok) { buzz(12); }
      at = 0; load();
    });
    const copyBtn = el("button", "btn-ghost", "Copy"); copyBtn.type = "button"; copyBtn.hidden = true;
    copyBtn.addEventListener("click", async () => { said.textContent = (await copy(area.value, area)) ? "Copied." : "Could not copy. Press and hold the text to copy it."; });
    const link = el("a", "btn-ghost", `Open ${b.name}`); link.hidden = true; if (b.page) { link.href = b.page; link.target = "_blank"; link.rel = "noopener noreferrer"; }
    const row = el("div", "run-links"); row.append(go, copyBtn, link);
    box.append(row, said, area);
    if (b.kind === "browser") {
      const mine = givenList(view);
      if (mine.length) {
        const back = el("details", "run-log"); back.append(el("summary", "pick-sum", "Given to a browser builder"));
        for (const n of mine) {
          const t = el("button", "btn-ghost", `Take #${n} back`); t.type = "button";
          t.addEventListener("click", async () => { t.disabled = true; const a = await post({ action: "take-back", numbers: [n] }).catch(() => ({ ok: false, text: "No connection. Nothing changed." })); said.textContent = a.text; t.disabled = a.ok; at = 0; load(); });
          back.append(t);
        }
        box.append(back);
      }
    }
    sheet.open(b.name, box, {});
  }

  function section() {
    let wrap = $("agents-builders-wrap");
    if (!wrap) {
      const anchor = $("agents-crew")?.closest("section"); if (!anchor) return null;
      wrap = el("section", "list"); wrap.id = "agents-builders-wrap"; wrap.setAttribute("aria-labelledby", "h-builders");
      const h = el("h2", "", "Builders"); h.id = "h-builders"; const note = el("p", "hint", "Every AI that can build. Tap one to give it an order. Nothing here merges or deploys. A free model's maker may keep what it is sent, so it sees the public repo only."), ol = el("ol", "rows"); ol.id = "agents-builders";
      wrap.append(h, note, ol); anchor.after(wrap);
    }
    return wrap;
  }
  function draw() {
    const wrap = section(); if (!wrap) return;
    const ol = $("agents-builders");
    if (state === "failed" && !view) { ol.replaceChildren(el("li", "hint blocked", "Harbor could not read the builders. That is not the same as none.")); return; }
    const rows = builderRows(view); if (!rows) { wrap.hidden = true; return; } // an older Harbor that does not send it
    wrap.hidden = false;
    ol.replaceChildren(...rows.map((r) => {
      const li = el("li"), x = el(r.kind === "seat" ? "div" : "button", `row${r.warn ? " blocked" : ""}`), m = el("span", "meta");
      if (r.kind !== "seat") { x.type = "button"; x.addEventListener("click", () => pick(r)); }
      for (const p of r.meta) m.append(el("span", "", p));
      x.append(el("span", `tag ${r.tagClass}`, r.tag), el("span", "title", r.name), m); li.append(x); return li;
    }));
  }
  async function load() {
    if (Date.now() - at < 20_000 && view) return;
    at = Date.now();
    try { view = await fetchView(); state = "ok"; } catch { state = "failed"; }
    try { draw(); } catch { /* the builders never stop the rest of the screen */ }
  }
  return { load, draw };
}
