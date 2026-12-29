// Spaces and Activity (runway 303 / 649U): Harbor's own lists on Rowboat's data, in place of its two framed screens. Read marks
// are Rowboat's, so a thing read here is read there. Text goes in through textContent only.

import { rowboatFetch } from "./session.js";
import { el } from "./progress.js";
import { dayWord, engineOf, readable } from "./chat.js";
import { toast } from "./pwa.js";

const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
export const when = (iso, now = new Date()) => { const d = dayWord(iso, now); return d === "Today" ? hhmm(iso) : d; };
/** A message on one line: no marks, no links' addresses. */
export const gist = (body, n = 140) => { const t = readable(body).replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** What the tab badges show: messages that name you, and whether any Space has something new. */
export function counts(snapshot) {
  const all = snapshot?.spaces ?? [];
  return { mentions: all.reduce((n, s) => n + (s.unreadMentions || 0), 0), fresh: all.some((s) => s.unreadRoots > 0 || s.threads?.length > 0) };
}
/** Shared Spaces by unread mentions, then unread, then newest; archived ones left out. */
export function orderSpaces(spaces, unread, last = new Map()) {
  const u = new Map((unread?.spaces ?? []).map((x) => [x.spaceId, x])), at = (s) => Date.parse(last.get(s.id)?.postedAt ?? s.createdAt ?? 0) || 0;
  return (spaces ?? []).filter((s) => !s.archived).map((s) => ({ ...s, mentions: u.get(s.id)?.unreadMentions ?? 0, unread: (u.get(s.id)?.unreadRoots ?? 0) + (u.get(s.id)?.threads ?? []).reduce((n, t) => n + t.unreadReplies, 0) }))
    .sort((a, b) => Number(b.mentions > 0) - Number(a.mentions > 0) || Number(b.unread > 0) - Number(a.unread > 0) || at(b) - at(a));
}
const SAID = { mention: "named you", here: "told everyone", dm: "wrote to you", reply: "replied", reaction: "reacted" };
const RANK = { mention: 0, here: 1, dm: 1, reply: 2, reaction: 3 };
/** Unread first, with the ones that name you on top; then the rest by time. */
export function splitActivity(items) {
  const fresh = (items ?? []).filter((i) => i.unread).sort((a, b) => RANK[a.kind] - RANK[b.kind] || Date.parse(b.at) - Date.parse(a.at));
  return { fresh, rest: (items ?? []).filter((i) => !i.unread) };
}
export const itemHref = (i) => `#/chat/${i.spaceId}/${i.threadRootId ?? i.message.id}`;

export function createSpaces({ api: host, apex, $, sheet }) {
  const api = (path, init) => rowboatFetch({ api: host, apex }, path, init);
  const get = async (path) => { const r = await api(path).catch(() => null); return r?.ok ? r.json().catch(() => null) : null; };
  const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  let me = null, members = new Map(), snapshot = null, view = null, timer = 0, seq = 0, kind = "", items = [], names = {}, cursor = null;

  async function who() {
    if (!me) me = (await get("/v1/me"))?.member?.id ?? null;
    if (!members.size) members = new Map(((await get("/v1/members"))?.members ?? []).map((m) => [m.id, m]));
  }
  const nameOf = (id) => names[id] ?? members.get(id)?.displayName ?? "Someone";
  function badges() {
    const c = counts(snapshot), a = $("activity-badge"), s = $("spaces-badge");
    a.hidden = !c.mentions; a.textContent = c.mentions > 99 ? "99+" : String(c.mentions); s.hidden = !c.fresh;
    a.setAttribute("aria-label", `${c.mentions} naming you`);
  }
  async function unread() { const j = await get("/v1/unread"); if (j?.spaces) { snapshot = j; badges(); } return j; }

  function spaceRow(s, last) {
    const li = el("li"), a = el("a", `row sp${s.unread ? " new" : ""}`), direct = s.kind === "direct", other = direct ? members.get((s.participants ?? []).find((id) => id !== me) ?? me) : null;
    const face = el("span", `face${engineOf(other) ? ` engine-${engineOf(other)}` : ""}`, direct ? (other?.displayName?.[0] ?? "?").toUpperCase() : "#"), t = el("span", "sp-text"), side = el("span", "sp-side"); face.setAttribute("aria-hidden", "true");
    t.append(el("b", "", direct ? other?.id === me ? "Notes to yourself" : other?.displayName ?? "Direct message" : s.name));
    t.append(el("span", "sp-last", last ? `${last.author?.memberId === me ? "You" : nameOf(last.author?.memberId)}: ${last.poll ? last.poll.question : gist(last.body)}` : "No messages yet"));
    if (last) side.append(el("span", "", when(last.postedAt)));
    if (s.unread) { const n = el("i", `count${s.mentions ? " me" : ""}`, String(s.mentions || s.unread)); n.setAttribute("aria-label", s.mentions ? `${s.mentions} naming you` : `${s.unread} unread`); side.append(n); }
    a.href = `#/space/${s.id}`; a.append(face, t, side); li.append(a); return li;
  }
  async function drawSpaces() {
    const mine = ++seq, status = $("spaces-status");
    const [list, un] = await Promise.all([get("/v1/spaces?includeDirect=true"), unread(), who()]);
    if (mine !== seq || view !== "spaces") return;
    if (!list?.spaces) { status.textContent = $("space-rows").children.length ? "No connection. Showing what was here." : "Can't reach the team. Check the connection, or sign in through Rowboat."; return; }
    const live = list.spaces.filter((s) => !s.archived), last = new Map();
    await Promise.all(live.slice(0, 24).map(async (s) => { const m = (await get(`/v1/spaces/${encodeURIComponent(s.id)}/stream?limit=3`))?.messages ?? []; const x = [...m].sort((a, b) => b.offset - a.offset).find((y) => !y.deletedAt); if (x) last.set(s.id, x); }));
    if (mine !== seq || view !== "spaces") return;
    status.textContent = "";
    const all = orderSpaces(live, un, last), put = (id, rows) => $(id).replaceChildren(...rows.map((s) => spaceRow(s, last.get(s.id))));
    put("space-rows", all.filter((s) => s.kind !== "direct")); put("dm-rows", all.filter((s) => s.kind === "direct" && (last.has(s.id) || s.unread)));
    $("dm-wrap").hidden = !$("dm-rows").children.length;
  }
  /** Write to one person or agent: their direct conversation, made on the first message. */
  async function pick() {
    await who();
    const list = el("ol", "find-list");
    for (const m of [...members.values()].filter((x) => x.displayName && !x.removedAt)) {
      const li = el("li"), b = el("button", "find-row"); b.type = "button"; b.append(el("span", "find-title", m.id === me ? "Notes to yourself" : m.displayName), el("span", "find-kind", engineOf(m) ? "Agent" : "Person"));
      b.addEventListener("click", async () => { b.disabled = true; const r = await post("/v1/direct", { memberId: m.id }), j = r?.ok ? await r.json().catch(() => null) : null; if (!j?.space) { b.disabled = false; return toast("Can't open that conversation right now."); } sheet.close(); location.hash = `#/space/${j.space.id}`; });
      li.append(b); list.append(li);
    }
    sheet.open("Write to", list, { wide: true });
  }

  function actRow(i) {
    const li = el("li"), a = el("a", `row sp${i.unread ? " new" : ""}`), first = i.actors?.[0]?.memberId, m = members.get(first), t = el("span", "sp-text"), side = el("span", "sp-side", when(i.at));
    const face = el("span", `face${engineOf(m) ? ` engine-${engineOf(m)}` : ""}`, (nameOf(first)[0] ?? "?").toUpperCase()); face.setAttribute("aria-hidden", "true");
    const more = i.actors?.length > 1 ? ` and ${i.actors.length - 1} more` : "";
    t.append(el("b", "", `${nameOf(first)}${more} ${SAID[i.kind] ?? "wrote"}${i.emoji ? ` ${i.emoji}` : ""}`), el("span", "sp-last", i.message.poll ? i.message.poll.question : gist(i.message.body) || "Deleted message"), el("span", "sp-where", i.spaceKind === "direct" ? "Direct message" : `In ${i.spaceName}`));
    a.href = itemHref(i); a.append(face, t, side); li.append(a); return li;
  }
  function paintActivity() {
    const { fresh, rest } = splitActivity(items);
    $("act-new").replaceChildren(...fresh.map(actRow)); $("act-new-wrap").hidden = !fresh.length; $("act-old").replaceChildren(...rest.map(actRow)); $("act-old-wrap").hidden = !rest.length;
    $("act-more").hidden = !cursor; $("act-read").hidden = !fresh.length;
    $("act-status").textContent = items.length ? "" : kind ? "Nothing of that kind yet." : "Nothing yet. When someone names you or replies to you, it shows here.";
  }
  async function drawActivity(next = false) {
    const mine = ++seq; const [j] = await Promise.all([get(`/v1/activity?limit=40${kind ? `&kinds=${kind}` : ""}${next && cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`), who(), next ? null : unread()]);
    if (mine !== seq || view !== "activity") return;
    if (!j?.items) { $("act-status").textContent = items.length ? "No connection. Showing what was here." : "Can't reach the team. Check the connection, or sign in through Rowboat."; return; }
    names = { ...names, ...j.names }; items = next ? [...items, ...j.items.filter((x) => !items.some((y) => y.id === x.id))] : j.items; cursor = j.nextCursor ?? null; paintActivity();
  }
  const look = () => { if (document.hidden) return; if (view === "spaces") drawSpaces(); else if (view === "activity" && items.length <= 40) drawActivity(); };
  return {
    open(v) { view = v; clearInterval(timer); timer = setInterval(look, 20_000); if (v === "spaces") drawSpaces(); else drawActivity(); },
    close() { view = null; seq++; clearInterval(timer); },
    unread,
    init() {
      $("spaces-write").addEventListener("click", pick);
      $("act-more").addEventListener("click", () => drawActivity(true));
      $("act-read").addEventListener("click", async (e) => { e.currentTarget.disabled = true; const r = await post("/v1/activity/read-all", {}); $("act-read").disabled = false; if (!r?.ok) return toast("Not marked. Check the connection."); drawActivity(); });
      for (const b of document.querySelectorAll("#act-kinds button")) b.addEventListener("click", () => { kind = b.dataset.kind; items = []; cursor = null; for (const x of document.querySelectorAll("#act-kinds button")) x.setAttribute("aria-pressed", String(x === b)); drawActivity(); });
      document.addEventListener("visibilitychange", look);
      setInterval(() => { if (!document.hidden && !view) unread(); }, 60_000); unread();
    },
  };
}
