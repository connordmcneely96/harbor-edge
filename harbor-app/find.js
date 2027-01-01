// Find (runway 296): one search for screens, sprints, builds, cards and apps. It opens in the sheet, reads only what the
// app already has, and sends nothing anywhere.

import { el } from "./progress.js";
import { nativeHref } from "./chat.js";

const SCREENS = [["Bridge", "#/bridge", "home progress spend"], ["Builds", "#/builds", "board shipped review"], ["All sprints", "#/sprints", "plan atlas mvp approve"], ["Spaces", "#/spaces", "team chat messages"], ["Activity", "#/activity", "mentions"], ["Agents", "#/agents", "claude grok gemini"], ["Tools and AI models", "#/catalog", "tool catalog mcp skills servers free models prices openrouter"]];
const MAX = 30;

/** Every word must match. A bare number finds that sprint first. */
export function findAll(query, { bridge = null, sprints = null } = {}) {
  const words = String(query ?? "").trim().toLowerCase().replace(/^#/, "").split(/\s+/).filter(Boolean);
  const hit = (...text) => { const t = text.filter(Boolean).join(" ").toLowerCase(); return words.every((w) => t.includes(w)); };
  const out = [];
  if (!words.length) return SCREENS.map(([title, href]) => ({ kind: "Screen", title, href }));
  for (const [title, href, more] of SCREENS) if (hit(title, more)) out.push({ kind: "Screen", title, href });
  for (const a of bridge?.apps ?? []) if (/^https:\/\//.test(a?.url ?? "") && hit(a.name, a.what)) out.push({ kind: "App", title: a.name, href: a.url });
  const seen = new Set();
  for (const x of [...(bridge?.decide ?? []), ...["building", "review", "onDeck", "shipped"].flatMap((c) => bridge?.builds?.[c] ?? [])]) {
    if (!x?.id || seen.has(x.id) || !hit(x.id, x.title)) continue;
    seen.add(x.id);
    const href = nativeHref(x.link) ?? (x.pull?.url || x.issue);
    if (href) out.push({ kind: x.kind ? "To decide" : "Build", title: x.title || x.id, href });
  }
  const plan = (s) => (sprints.groups ?? []).find((g) => g[0] === s.group)?.[1] ?? "Sprint"; // one number can be in two plans
  const list = (sprints?.sprints ?? []).filter((s) => hit(s.id, s.ref, s.title, s.section));
  const exact = words.length === 1 ? list.findIndex((s) => s.id.toLowerCase() === words[0]) : -1;
  if (exact >= 0) { const [s] = list.splice(exact, 1); out.unshift({ kind: plan(s), title: s.title, id: s.id, sprint: s }); }
  for (const s of list) out.push({ kind: plan(s), title: s.title, id: s.id, sprint: s });
  return out.slice(0, MAX);
}

export function openFind({ sheet, bridge, sprints, showSprint }) {
  const box = el("div", "find"), input = el("input", "catalog-search"), list = el("ol", "find-list"), none = el("p", "hint");
  input.type = "search"; input.placeholder = "A sprint number, a name, a screen…"; input.autocomplete = "off"; input.enterKeyHint = "go"; input.setAttribute("aria-label", "Find");
  none.setAttribute("role", "status");
  const draw = () => {
    const got = findAll(input.value, { bridge: bridge(), sprints: sprints() });
    list.replaceChildren(...got.map((r) => {
      const li = el("li"), a = el(r.sprint ? "button" : "a", "find-row");
      if (r.sprint) { a.type = "button"; a.addEventListener("click", () => showSprint(r.sprint)); }
      else { a.href = r.href; if (/^https:/.test(r.href)) { a.target = "_blank"; a.rel = "noopener"; } a.addEventListener("click", () => sheet.close()); }
      a.append(el("span", "find-title", r.id && !/^[0-9a-f]{8}$/.test(r.id) ? `${r.id}  ${r.title}` : r.title), el("span", "find-kind", r.kind));
      li.append(a); return li;
    }));
    none.textContent = got.length ? "" : sprints() ? "Nothing matches." : "Nothing matches yet. The sprint list is still loading.";
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") list.querySelector(".find-row")?.click(); });
  box.append(input, none, list); draw();
  sheet.open("Find", box, { wide: true }); input.focus();
  return { draw };
}
