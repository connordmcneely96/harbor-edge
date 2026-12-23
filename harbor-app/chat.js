// Harbor chat pane (runway 29d): read a Rowboat thread, reply, and mention an agent without leaving Harbor.
// The messages are Rowboat's own, read and posted through Rowboat's API with the Harbor session (session.js), so both
// apps show one conversation. Decisions stay with the reactions in the thread: this pane has no approve button.
// Routes used (all already used server-side in src/): GET /v1/spaces/:space/threads/:root?limit=, POST
// /v1/spaces/:space/messages {threadRoot, body, actingMode}, GET /v1/members. Text goes in through textContent only.

import { rowboatFetch } from "./session.js";

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const LIMIT = 200;

/** "/<org>/s/<space>/t/<root>" (the Bridge's thread link) → { space, root }, or null. */
export function parseThreadLink(link) {
  const m = /^\/[^/?#]+\/s\/([^/?#]+)\/t\/([^/?#]+)/.exec(link || "");
  return m && ID.test(m[1]) && ID.test(m[2]) ? { space: m[1], root: m[2] } : null;
}

/** The Harbor route that opens a thread's chat pane, or null when the link isn't a thread. */
export function chatHref(link) {
  const t = parseThreadLink(link);
  return t ? `#/chat/${t.space}/${t.root}` : null;
}

/** "#/chat/<space>/<root>" → { space, root }, or null. */
export function parseChatHash(hash) {
  const m = /^#\/chat\/([^/]+)\/([^/]+)$/.exec(hash || "");
  return m && ID.test(m[1]) && ID.test(m[2]) ? { space: m[1], root: m[2] } : null;
}

/** Members that are agents (same test as src/wake.ts: an owner or an agentKind). */
export function agentsOf(members) {
  return (members || []).filter((m) => m && (m.ownerId || m.agentKind) && m.displayName);
}

/**
 * Text to post: trimmed, capped, empty → null. Rowboat only reads a mention as a link token, [@Name](#member:<id>), so
 * "@Name" of a known agent becomes one; as plain text it would reach nobody.
 */
export function composeBody(text, agents = []) {
  let t = (text || "").trim().slice(0, 60_000);
  for (const a of [...agents].sort((x, y) => y.displayName.length - x.displayName.length)) {
    const name = a.displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    t = t.replace(new RegExp(`(^|[^\\w[@])@${name}(?![\\w])`, "g"), (_, before) => `${before}[@${a.displayName.replace(/[\[\]]/g, "")}](#member:${a.id})`);
  }
  return t || null;
}

/** A message as people read it: mention tokens become "@Name". */
export const readable = (body) => String(body || "").replace(/\[([@#][^\]\n]*)\]\(#(?:member:[^)\s]+|space:[^)\s]+|here|rowboat)\)/g, "$1");

/** Adds "@Name " to the draft once, at the start of a new word. */
export function withMention(draft, name) {
  const tag = `@${name}`;
  if ((draft || "").includes(tag)) return draft;
  return `${draft || ""}${draft && !/\s$/.test(draft) ? " " : ""}${tag} `;
}

/** Thread messages in reading order: root first, deleted and empty ones dropped. */
export function visible(thread) {
  return [thread?.root, ...(thread?.messages || [])].filter((m) => m && !m.deletedAt && m.body);
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function hhmm(iso) { const d = new Date(iso); return Number.isNaN(+d) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }

export function createChat({ api: host, apex, org, $ }) {
  let cur = null, names = new Map(), agents = [], timer = 0, me = null, sending = false;
  const api = (path, init) => rowboatFetch({ api: host, apex }, path, init);

  async function loadMembers() {
    if (agents.length) return;
    const r = await api("/v1/members").catch(() => null);
    if (!r?.ok) return;
    const { members } = await r.json().catch(() => ({}));
    names = new Map((members || []).map((m) => [m.id, m.displayName]));
    agents = agentsOf(members);
    const box = $("chat-agents"); box.replaceChildren();
    for (const a of agents) {
      const b = el("button", "chip", `@${a.displayName}`); b.type = "button";
      b.addEventListener("click", () => { const i = $("chat-input"); i.value = withMention(i.value, a.displayName); i.focus(); });
      box.append(b);
    }
  }

  async function refresh() {
    if (!cur) return;
    const status = $("chat-status");
    const r = await api(`/v1/spaces/${encodeURIComponent(cur.space)}/threads/${encodeURIComponent(cur.root)}?limit=${LIMIT}`).catch(() => null);
    if (!r) { status.textContent = "Signed out. Open Rowboat once, then come back."; return; }
    if (!r.ok) { status.textContent = `Can't read this thread (HTTP ${r.status}).`; return; }
    const thread = await r.json().catch(() => null);
    status.textContent = "";
    const list = $("chat-msgs"), stick = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    list.replaceChildren();
    for (const m of visible(thread)) {
      const mine = me && m.author?.memberId === me;
      const li = el("li", `msg${mine ? " mine" : ""}`);
      li.append(el("span", "who", `${names.get(m.author?.memberId) || "Someone"} · ${hhmm(m.postedAt)}`), el("p", "txt", readable(m.body)));
      const rx = (m.reactions || []).filter((x) => x.memberIds?.length).map((x) => `${x.emoji} ${x.memberIds.length}`).join("  ");
      if (rx) li.append(el("span", "rx", rx));
      list.append(li);
    }
    if (!list.children.length) list.append(el("li", "empty", "No messages yet."));
    if (stick) list.scrollTop = list.scrollHeight;
  }

  async function send(e) {
    e.preventDefault();
    const input = $("chat-input"), body = composeBody(input.value, agents);
    if (!body || !cur || sending) return;
    sending = true; $("chat-send").disabled = true;
    const r = await api(`/v1/spaces/${encodeURIComponent(cur.space)}/messages`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadRoot: cur.root, body, actingMode: "direct" }),
    }).catch(() => null);
    sending = false; $("chat-send").disabled = false;
    if (r?.ok) { input.value = ""; $("chat-status").textContent = ""; refresh(); }
    else $("chat-status").textContent = r ? `Not sent (HTTP ${r.status}). Your text is still here.` : "Not sent: signed out. Your text is still here.";
  }

  return {
    open(t) {
      cur = t;
      $("chat-rowboat").href = `#/r/${org}/s/${t.space}/t/${t.root}`;
      refresh(); loadMembers().then(refresh);
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden) refresh(); }, 8000);
    },
    close() { clearInterval(timer); cur = null; },
    init() {
      $("chat-form").addEventListener("submit", send);
      api("/v1/me").then((r) => r?.ok && r.json()).then((j) => { me = j?.member?.id ?? null; }).catch(() => {});
    },
  };
}
