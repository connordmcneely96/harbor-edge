// Harbor conversations (runway 29d, 29e, 303): a Space's stream or one thread. Read, reply, mention, react, vote, attach.
// The messages and files are Rowboat's own, accessed through Rowboat's API with the Harbor session (session.js), so
// both apps show one conversation and the same files. A build decision never happens here by a stray tap: its buttons open the
// Decide deck, and only reactions that decide nothing are offered (src/intake.ts reads ✅ 👍 🚀 ✔️ as "build it").
// Text goes in through textContent only; images load via rowboatFetch + object URLs and clear when leaving the Space.

import { chipsWithStatus, render as renderChips, threadFacts } from "./chips.js";
import { rowboatFetch } from "./session.js";
import { rich } from "./rich.js";
import { toast } from "./pwa.js";
import { NOT_SAVED } from "./offline.js";
import { apiHostOf, attachmentMarkdown, blobApiUrl, filesHref, formatBytes, parseMessageParts, uploadBlob } from "./files.js";
import { createTalk } from "./talk.js";
import { sendOnce } from "./waiting.js";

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

/** Full message body including uploaded attachments as canonical Rowboat blob wire links. */
export function composeMessage(text, agents = [], attachments = [], host = "", spaceId = "") {
  const body = composeBody(text, agents);
  const lines = host && spaceId
    ? (attachments || [])
      .filter((a) => a && a.status === "done" && a.blob?.hash)
      .map((a) => attachmentMarkdown(host, spaceId, a.blob, a.name))
    : [];
  // A long text gives way, never a link: half a link is a lost file. Rowboat takes 65,536 characters.
  const links = lines.join("\n");
  return [body?.slice(0, Math.max(0, 65_000 - links.length)), links].filter(Boolean).join("\n\n") || null;
}

/** A message as people read it: mention tokens become "@Name". */
export const readable = (body) => String(body || "").replace(/\[([@#][^\]\n]*)\]\(#(?:member:[^)\s]+|space:[^)\s]+|here|rowboat)\)/g, "$1");

/** Adds "@Name " to the draft once, at the start of a new word. */
export function withMention(draft, name) {
  const tag = `@${name}`;
  if ((draft || "").includes(tag)) return draft;
  return `${draft || ""}${draft && !/\s$/.test(draft) ? " " : ""}${tag} `;
}

/**
 * The engine a member speaks for, from the member record only (its name and agentKind), never from message text.
 * Returns "gemini" | "claude" | "grok" | "antigravity" | "agent" (any other agent) | null (a person or unknown).
 */
export function engineOf(member) {
  if (!member || !(member.ownerId || member.agentKind)) return null;
  // The name a person gave the seat wins; its connector kind only fills in when the name says nothing.
  const from = (v) => ["antigravity", "gemini", "claude", "grok"].find((e) => String(v || "").toLowerCase().includes(e));
  return from(member.displayName) || from(member.agentKind) || "agent";
}

/** GitHub pull request links in a text: [{ repo, number, url }], one per pull request, in order. */
export function pullLinks(text) {
  const out = [], seen = new Set();
  for (const m of String(text || "").matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?![\d\w])/g)) {
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    out.push({ repo: m[1], number: Number(m[2]), url: m[0] });
  }
  return out;
}

/** Thread messages in reading order: root first, deleted and empty ones dropped. */
export function visible(thread) {
  return [thread?.root, ...(thread?.messages || [])].filter((m) => m && !m.deletedAt && m.body);
}

/** "#/space/<id>" → { space, root: null }, or null. */
export function parseSpaceHash(hash) {
  const m = /^#\/space\/([^/]+)$/.exec(hash || "");
  return m && ID.test(m[1]) ? { space: m[1], root: null } : null;
}
/** Harbor's own screen for a Rowboat link: a thread, a Space, else Rowboat's page in the frame. */
export function nativeHref(link) {
  const s = /^\/[^/?#]+\/s\/([^/?#]+)\/?$/.exec(link || "");
  return chatHref(link) ?? (s && ID.test(s[1]) ? `#/space/${s[1]}` : link ? `#/r${link}` : null);
}
/** Reactions a person can add here. None of them means anything to Harbor's agent. */
export const SAFE = ["👀", "🎉", "❤️", "😂", "🙏"];
/** A poll that decides a build: Harbor's agent asked it. It is answered in the Decide deck, with an undo, never in the stream. */
export const isDecision = (m, author) => !!m?.poll && !!(author?.ownerId || author?.agentKind) && /^(Build|Spec for) "/.test(m.poll.question || "");
export const pollOpen = (p, now = Date.now()) => !!p && !p.endedAt && !(Date.parse(p.expiresAt) <= now);
/** Fresh page over what is on screen: earlier pages stay, the page's own stretch is replaced. A gap drops the older part. */
export function mergePage(have, page) {
  const list = [...(page || [])].sort((a, b) => a.offset - b.offset), first = list[0]?.offset, last = have.at(-1)?.offset ?? -1;
  return !list.length ? [] : first > last ? list : [...have.filter((m) => m.offset < first), ...list];
}
/** One message follows another by the same author within five minutes: no need to name them again. */
export const follows = (a, b) => !!a && !a.poll && a.author?.memberId === b.author?.memberId && Date.parse(b.postedAt) - Date.parse(a.postedAt) < 300_000;
export function dayWord(iso, now = new Date()) {
  const d = new Date(iso); if (Number.isNaN(+d)) return "";
  const at = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), n = Math.round((at(now) - at(d)) / 86_400_000);
  return n === 0 ? "Today" : n === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
/** The word being typed after an @, or null. */
export const atWord = (text) => /(?:^|\s)@([\w .-]{0,30})$/.exec(text || "")?.[1]?.toLowerCase() ?? null;

const LONG = 900;
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function hhmm(iso) { const d = new Date(iso); return Number.isNaN(+d) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }

/** `decide(messageId)` opens the Decide deck on that poll's card and answers (as a promise) whether it did. `read()` is told when a mark moved. */
export function createChat({ api: host, apex, org, $, sheet, decide = async () => false, read = () => {}, offline = null, waiting = null, listen = null }) {
  let cur = null, members = new Map(), people = [], spaces = new Map(), timer = 0, me = null, sending = false;
  let attachments = [], attachSeq = 0, viewSeq = 0, talk = null;
  let msgs = [], rootMsg = null, more = false, drawn = "", newFrom = null, marked = 0, ready = false;
  let chipKey = "", chipsShown = false, bridgeNow = null, bridgeAsked = false;
  // The Bridge answer the app already loaded and kept. Unreadable or missing = no facts = no buttons (never "nothing").
  const lastBridge = () => { try { return JSON.parse(localStorage.getItem("harbor-bridge-last") || "null"); } catch { return null; } };
  const opened = new Set(); // long messages someone unfolded
  const imgUrls = new Map();
  const hostName = apiHostOf(host);
  const api = (path, init) => rowboatFetch({ api: host, apex }, path, init);
  const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const enc = encodeURIComponent, base = () => `/v1/spaces/${enc(cur.space)}`;
  const savedNames = new Map(); // names from the copy kept on this phone, used only until the live member list arrives
  const nameOf = (id) => members.get(id)?.displayName || savedNames.get(id) || "Someone";
  // Offline copy (runway 310): the thread is kept after every good read and shown, with its time, when there is no signal.
  const threadId = () => `thread:${cur.space}/${cur.root ?? ""}`;
  const saved = () => $("chat-saved") ?? { textContent: "" };
  const keepBtn = () => $("chat-keep");
  let keptKey = "", keptAt = 0; // the open thread is read every few seconds: it is written again only when it changed, or to freshen its time
  async function keepThread(marked) {
    if (!offline?.working || !cur) return null;
    const key = `${threadId()}|${msgs.length}|${msgs.reduce((t, m) => Math.max(t, m.offset || 0), 0)}|${JSON.stringify(msgs).length}`;
    if (!marked && key === keptKey && Date.now() - keptAt < 300_000) return null;
    keptKey = key; keptAt = Date.now();
    const at = cur, kind = spaces.get(at.space)?.kind, list = msgs.slice(-100);
    const names = {}; for (const m of [rootMsg, ...list]) { const id = m?.author?.memberId, n = id && members.get(id)?.displayName; if (n) names[id] = n; }
    const r = await offline.keep([{ id: `thread:${at.space}/${at.root ?? ""}`, kind: "thread", owner: offline.person, private: kind !== "public", keepOffline: marked || undefined, data: { root: rootMsg, messages: list, names, where: spaceName() } }]);
    if (!r) keptKey = ""; // not kept: try again at the next read
    return r;
  }
  async function showKeep() {
    const b = keepBtn(); if (!b) return;
    b.hidden = !offline?.working;
    const r = offline?.working && cur ? await offline.read(threadId()) : null;
    const on = r?.state === "saved" && r.keepOffline;
    b.setAttribute("aria-pressed", String(!!on)); b.textContent = on ? "Kept on this phone" : "Keep on this phone";
  }
  async function toggleKeep() {
    const b = keepBtn(); if (!b || !cur || b.disabled) return;
    b.disabled = true;
    try {
      const on = b.getAttribute("aria-pressed") !== "true";
      let ok = false;
      if (on) { ok = !!(await keepThread(true)) && (await offline.mark(threadId(), true)); }
      else ok = await offline.mark(threadId(), false);
      if (!ok) toast(on ? "Could not keep it on this phone. Nothing changed." : "Could not change it. Nothing changed.");
      else toast(on ? "Kept on this phone." : "No longer kept on purpose.");
    } finally { b.disabled = false; await showKeep(); }
  }
  /** No signal and nothing on screen yet: the copy, with its time, or the words that say there is none. */
  async function showCopy(mySeq) {
    const status = $("chat-status"), list = $("chat-msgs");
    if (!offline) { status.textContent = "Can't reach the team. Check the connection, or sign in through Rowboat."; return; }
    const r = offline?.working ? await offline.read(threadId()) : { state: "unreadable" };
    if (mySeq !== viewSeq || !cur) return;
    if (r.state === "saved" && Array.isArray(r.data?.messages)) {
      savedNames.clear(); for (const [id, n] of Object.entries(r.data.names ?? {})) if (typeof n === "string") savedNames.set(id, n);
      msgs = r.data.messages; rootMsg = r.data.root ?? null; more = false; drawn = ""; marked = Math.max(0, ...msgs.map((m) => m.offset || 0)); // nothing to mark read from a copy
      status.textContent = `Saved ${r.age}. No signal.`; saved().textContent = `Saved ${r.age}`; paint();
    } else {
      savedNames.clear();
      status.textContent = r.state === "none" ? `${NOT_SAVED}. Check the connection.` : "Can't read what is saved on this phone. Check the connection.";
      if (!msgs.length) list.replaceChildren(el("li", "empty", r.state === "none" ? NOT_SAVED : "Could not read what is saved on this phone"));
    }
  }
  const draftKey = () => `harbor-msg:${cur.space}/${cur.root ?? ""}`;
  const keep = () => { try { const v = $("chat-input").value; if (v) sessionStorage.setItem(draftKey(), v); else sessionStorage.removeItem(draftKey()); } catch { /* storage off */ } };

  function clearImages() {
    for (const v of imgUrls.values()) { if (typeof v === "string" && v.startsWith("blob:")) URL.revokeObjectURL(v); }
    imgUrls.clear();
  }

  function renderAttachments() {
    const box = $("chat-attachments");
    box.replaceChildren();
    for (const a of attachments) {
      const label = a.status === "uploading" ? `Uploading ${a.name}…` : a.status === "error" ? `✕ ${a.name} (${a.error})` : `✕ ${a.name}${a.size ? `, ${formatBytes(a.size)}` : ""}`;
      const b = el("button", `chip attach-chip${a.status === "error" ? " attach-err" : ""}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `Remove ${a.name}`);
      b.addEventListener("click", () => { attachments = attachments.filter((x) => x.id !== a.id); renderAttachments(); });
      box.append(b);
    }
    $("chat-send").disabled = sending || attachments.some((a) => a.status === "uploading");
  }

  async function addFiles(e) {
    const files = [...(e.target.files || [])];
    e.target.value = ""; $("chat-attach").hidden = true; $("chat-plus").setAttribute("aria-expanded", "false");
    if (!files.length || !cur) return;
    const space = cur.space, mySeq = viewSeq;
    for (const file of files) {
      const entry = { id: ++attachSeq, name: file.name || `photo-${Date.now()}.jpg`, size: file.size || 0, status: "uploading" };
      attachments.push(entry);
      renderAttachments();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const blob = await uploadBlob(api, space, bytes, file.type || "application/octet-stream");
        if (mySeq !== viewSeq || cur?.space !== space) return;
        entry.status = "done"; entry.blob = blob; entry.size = blob.size ?? entry.size;
      } catch (err) {
        if (mySeq !== viewSeq || cur?.space !== space) return;
        entry.status = "error"; entry.error = err?.message || "failed";
      }
      renderAttachments();
    }
  }

  async function hydrateImage(img, note, spaceId, hash, mySeq) {
    const key = `${spaceId}:${hash}`;
    const cached = imgUrls.get(key);
    if (typeof cached === "string" && cached.startsWith("blob:")) { img.src = cached; img.hidden = false; note.textContent = ""; return; }
    if (cached === "failed") { note.textContent = "Image unavailable."; return; }
    // The list is redrawn while an image loads, so every copy drawn meanwhile waits for the same bytes.
    const show = (src, text) => { for (const w of waiting) { if (src) { w.img.src = src; w.img.hidden = false; } w.note.textContent = text; } };
    if (Array.isArray(cached)) { cached.push({ img, note }); return; }
    const waiting = [{ img, note }];
    imgUrls.set(key, waiting);
    const r = await api(blobApiUrl("", spaceId, hash)).catch(() => null);
    if (mySeq !== viewSeq) { imgUrls.delete(key); return; }
    if (!r?.ok) { imgUrls.set(key, "failed"); show(null, r?.status === 403 ? "Private image." : "Image unavailable."); return; }
    const obj = await r.blob();
    if (mySeq !== viewSeq) { imgUrls.delete(key); return; }
    const url = URL.createObjectURL(obj);
    imgUrls.set(key, url);
    show(url, "");
  }

  async function loadMembers() {
    if (members.size) return;
    const [m, s] = await Promise.all([api("/v1/members").catch(() => null), api("/v1/spaces?includeDirect=true").catch(() => null)]);
    const list = m?.ok ? (await m.json().catch(() => ({}))).members ?? [] : [];
    members = new Map(list.map((x) => [x.id, x]));
    people = list.filter((x) => x.displayName && !x.removedAt && x.id !== me);
    if (s?.ok) spaces = new Map(((await s.json().catch(() => ({}))).spaces ?? []).map((x) => [x.id, x]));
    drawn = ""; // names arrived: draw again
  }
  function spaceName() {
    const s = spaces.get(cur.space); if (!s) return "";
    return s.kind === "direct" ? nameOf((s.participants ?? []).find((id) => id !== me) ?? me) : s.name;
  }
  function heading() { const n = spaceName(); $("h-chat").textContent = cur.root ? "Thread" : n || "Space"; $("chat-where").textContent = cur.root && n ? `In ${n}` : ""; }

  /** Quick buttons: set once per open thread, so the order never moves under a finger. A throw here never touches sending. */
  function fillBox(text) {
    try {
      const i = $("chat-input"), have = i.value;
      const joined = have + (have && !/\s$/.test(have) ? " " : "") + text;
      if (joined.length > (i.maxLength > 0 ? i.maxLength : 60000)) return toast("No room left in the message for that.");
      i.value = joined; i.focus(); i.setSelectionRange(joined.length, joined.length);
      keep(); grow(); suggest();
    } catch { /* a button never stops the message */ }
  }
  /** Once per visit. No answer means no buttons, and nothing else changes. */
  async function askBridge() {
    if (bridgeAsked) return;
    bridgeAsked = true;
    try { const r = await api("/api/v1/bridge"); if (r?.ok) bridgeNow = await r.json(); } catch { return; }
    if (bridgeNow && typeof bridgeNow === "object") drawChips();
  }
  function drawChips() {
    try {
      if (!cur) return;
      let box = $("chat-chips");
      if (!box) { const before = $("chat-agents"); if (!before?.parentNode) return; box = el("div", "chips chat-chips"); box.id = "chat-chips"; box.setAttribute("aria-label", "Quick buttons"); before.parentNode.insertBefore(box, before); }
      const key = `${cur.space}/${cur.root ?? ""}`;
      if (key !== chipKey) { chipKey = key; chipsShown = false; box.replaceChildren(); }
      if (chipsShown || !cur.root) return;
      const b = lastBridge() ?? bridgeNow; if (!b) return void askBridge(); // a thread opened straight from a link: the Bridge was never loaded here
      const f = threadFacts(b, cur, people); if (!f) return;
      const r = chipsWithStatus(f.place, f.facts), bar = r.status === "ok" ? renderChips(r.chips, fillBox) : null;
      if (bar) { box.replaceChildren(bar); chipsShown = true; }
    } catch { /* no buttons is fine */ }
  }

  function suggest() {
    const w = atWord($("chat-input").value.slice(0, $("chat-input").selectionStart ?? undefined)), box = $("chat-agents");
    const hit = w == null ? [] : people.filter((p) => p.displayName.toLowerCase().includes(w.trim())).sort((a, b) => Number(!!engineOf(b)) - Number(!!engineOf(a))).slice(0, 8);
    box.replaceChildren(...hit.map((p) => {
      const b = el("button", "chip", `@${p.displayName}`); b.type = "button";
      b.addEventListener("click", () => { const i = $("chat-input"), at = i.selectionStart ?? i.value.length; const before = i.value.slice(0, at).replace(/@[\w .-]*$/, ""); i.value = `${before}@${p.displayName} ${i.value.slice(at)}`; const c = before.length + p.displayName.length + 2; i.focus(); i.setSelectionRange(c, c); keep(); suggest(); });
      return b;
    }));
  }

  // ── one message ──
  function pollBox(m) {
    const p = m.poll, box = el("div", "poll"), open = pollOpen(p), decision = isDecision(m, members.get(m.author?.memberId));
    const by = (id) => (p.votes || []).find((v) => v.answerId === id)?.memberIds ?? [], total = new Set((p.votes || []).flatMap((v) => v.memberIds)).size;
    box.append(el("b", "", p.question));
    if (decision) {
      const chosen = p.answers.find((a) => by(a.id).length);
      if (chosen) box.append(el("span", "hint", `${nameOf(by(chosen.id)[0])} chose: ${chosen.text}`));
      else { const b = el("button", "btn-ghost", "Decide"); b.type = "button"; b.addEventListener("click", async () => { b.disabled = true; const ok = await decide(m.id); b.disabled = false; if (!ok) toast("This one isn't waiting for a decision any more."); }); box.append(b); }
      return box;
    }
    for (const a of p.answers) {
      const n = by(a.id).length, mine = by(a.id).includes(me), b = el(open ? "button" : "div", `poll-a${mine ? " on" : ""}`);
      b.append(el("span", "", `${a.emoji ? `${a.emoji} ` : ""}${a.text}`), el("span", "poll-n", String(n))); b.style.setProperty("--share", `${total ? Math.round((100 * n) / total) : 0}%`);
      if (open) { b.type = "button"; b.setAttribute("aria-pressed", String(mine)); b.addEventListener("click", async () => { b.disabled = true; const r = await post(`${base()}/messages/${enc(m.id)}/poll/votes`, { answerId: a.id, action: mine ? "remove" : "add", actingMode: "direct" }); if (!r?.ok) toast("Vote not sent. Try again."); drawn = ""; refresh(); }); }
      box.append(b);
    }
    if (!open) box.append(el("span", "hint", "Closed"));
    return box;
  }
  async function react(m, emoji) {
    const mine = (m.reactions || []).find((x) => x.emoji === emoji)?.memberIds?.includes(me);
    const r = await post(`${base()}/messages/${enc(m.id)}/reactions`, { emoji, action: mine ? "remove" : "add", actingMode: "direct" });
    if (!r?.ok) toast("Reaction not sent."); drawn = ""; refresh();
  }
  function actions(m) {
    const box = el("div", "msg-acts"), row = el("div", "chips");
    for (const e of SAFE) { const b = el("button", "chip", e); b.type = "button"; b.setAttribute("aria-label", `React ${e}`); b.addEventListener("click", () => { sheet.close(); react(m, e); }); row.append(b); }
    box.append(row);
    const act = (label, run) => { const b = el("button", "btn-ghost", label); b.type = "button"; b.addEventListener("click", run); box.append(b); };
    if (!cur.root) act("Reply in a thread", () => { sheet.close(); location.hash = `#/chat/${cur.space}/${m.id}`; });
    const say = m.poll ? "" : parseMessageParts(m.body, hostName).filter((x) => x.kind === "text").map((x) => x.text).join("\n\n");
    if (say && listen?.ok(say)) act("Listen", () => listen.open(m.id, nameOf(m.author?.memberId), say)); // the sheet is replaced by the player, not closed first
    act("Copy the text", () => { navigator.clipboard?.writeText(readable(m.body)).then(() => toast("Copied."), () => toast("Copying isn't allowed here.")); sheet.close(); });
    act("Open in Rowboat", () => { const to = `#/r/${org}/s/${cur.space}/t/${cur.root ?? m.id}`; sheet.close(); location.hash = to; }); // edit and delete live there
    sheet.open(nameOf(m.author?.memberId), box, { fit: true });
  }

  function draw1(m, before, mySeq) {
    const who = members.get(m.author?.memberId), engine = engineOf(who), cont = follows(before, m);
    const li = el("li", `msg${cont ? " cont" : ""}${engine ? ` engine engine-${engine}` : ""}`), side = el("div", "msg-side"), body = el("div", "msg-body");
    if (!cont) { const a = el("span", "face", (nameOf(m.author?.memberId)[0] || "?").toUpperCase()); a.setAttribute("aria-hidden", "true"); side.append(a); }
    const top = el("div", "who"); top.append(el("b", cont ? "sr" : "", nameOf(m.author?.memberId)), el("time", cont ? "sr" : "", hhmm(m.postedAt))); if (m.editedAt) top.append(el("span", "", "edited")); body.append(top);
    const dots = el("button", "msg-more"); dots.type = "button"; dots.setAttribute("aria-label", `More for this message from ${nameOf(m.author?.memberId)}`); dots.append(el("i"), el("i"), el("i")); dots.addEventListener("click", () => actions(m));
    if (m.poll) body.append(pollBox(m));
    else for (const part of parseMessageParts(m.body, hostName)) {
      if (part.kind === "text") {
        const t = readable(part.text).trim();
        if (!t) continue;
        const fold = t.length > LONG && !opened.has(m.id), r = rich(t); r.classList.add("txt"); if (fold) r.classList.add("fold"); body.append(r);
        if (fold) { const b = el("button", "msg-link", "Show all of it"); b.type = "button"; b.addEventListener("click", () => { opened.add(m.id); r.classList.remove("fold"); b.remove(); }); body.append(b); }
        for (const pr of pullLinks(t)) { const a = el("a", "msg-pr", `${pr.repo.split("/")[1]} #${pr.number}`); a.href = pr.url; a.target = "_blank"; a.rel = "noopener"; body.append(a); }
      } else if (part.kind === "image") {
        const wrap = el("div", "msg-media"), link = el("a", "msg-img-link"), img = el("img", "msg-img"), note = el("span", "hint", part.name);
        link.href = blobApiUrl(host, part.spaceId, part.hash, { name: part.name }) || "#"; link.target = "_blank"; link.rel = "noopener";
        img.alt = part.name; if (part.width && part.height) { img.width = part.width; img.height = part.height; } img.hidden = true;
        link.append(img); wrap.append(link, note); body.append(wrap);
        hydrateImage(img, note, part.spaceId, part.hash, mySeq);
      } else {
        const a = el("a", "msg-file", part.name);
        a.href = blobApiUrl(host, part.spaceId, part.hash, { name: part.name, download: true }) || "#"; a.target = "_blank"; a.rel = "noopener"; a.setAttribute("download", part.name); body.append(a);
      }
    }
    const rx = (m.reactions || []).filter((x) => x.memberIds?.length);
    if (rx.length) {
      const row = el("div", "rxs");
      for (const x of rx) { // only a harmless one can be tapped; the rest are shown
        const safe = SAFE.includes(x.emoji), b = el(safe ? "button" : "span", `rx${x.memberIds.includes(me) ? " on" : ""}`, `${x.emoji} ${x.memberIds.length}`);
        b.title = x.memberIds.map(nameOf).join(", "); if (safe) { b.type = "button"; b.setAttribute("aria-pressed", String(x.memberIds.includes(me))); b.addEventListener("click", () => react(m, x.emoji)); }
        row.append(b);
      }
      body.append(row);
    }
    if (!cur.root && m.replyCount) { const a = el("a", "msg-link", `${m.replyCount} ${m.replyCount === 1 ? "reply" : "replies"}${m.lastReplyAt ? `, last ${dayWord(m.lastReplyAt) === "Today" ? hhmm(m.lastReplyAt) : dayWord(m.lastReplyAt)}` : ""}`); a.href = `#/chat/${cur.space}/${m.id}`; body.append(a); }
    li.append(side, body, dots); return li;
  }

  function paint() {
    const list = $("chat-msgs"), all = (cur.root ? [rootMsg, ...msgs] : msgs).filter((m) => m && !m.deletedAt && (m.body || m.poll));
    const sig = JSON.stringify([more, newFrom, members.size, all.map((m) => [m.id, m.editedAt, m.replyCount, m.reactions, m.poll?.votes, m.poll?.endedAt])]);
    if (sig === drawn) return; // nothing moved: leave the reader's place, selection and half-finished tap alone
    const first = !drawn || !list.children.length, stick = first || list.scrollHeight - list.scrollTop - list.clientHeight < 80, fromEnd = list.scrollHeight - list.scrollTop;
    drawn = sig; list.replaceChildren();
    if (more) { const li = el("li", "msg-day"), b = el("button", "btn-ghost", "Show earlier"); b.type = "button"; b.addEventListener("click", earlier); li.append(b); list.append(li); }
    let before = null, day = "", line = null;
    for (const m of all) {
      const d = dayWord(m.postedAt); if (d !== day) { day = d; before = null; list.append(el("li", "msg-day", d)); }
      if (newFrom != null && !line && m.offset > newFrom && m.author?.memberId !== me && m !== rootMsg) { line = el("li", "msg-day msg-new", "New"); before = null; list.append(line); }
      list.append(draw1(m, before, viewSeq)); before = m;
    }
    if (!all.length) list.append(el("li", "empty", "No messages yet. Say something below."));
    if (first && line) line.scrollIntoView({ block: "center" }); else if (stick) list.scrollTop = list.scrollHeight; else list.scrollTop = list.scrollHeight - fromEnd;
    mark();
  }
  /** Read up to here, once the newest message is on screen and someone is looking. */
  async function mark() {
    const list = $("chat-msgs"), top = Math.max(0, ...msgs.map((m) => m.offset), ...msgs.flatMap((m) => (m.reactions || []).map((x) => x.lastOffset || 0)));
    if (!cur || document.hidden || !top || top <= marked || list.scrollHeight - list.scrollTop - list.clientHeight > 80) return;
    const was = marked; marked = top;
    const r = await post(`${base()}/read`, { offset: top, ...(cur.root ? { threadRootId: cur.root } : {}) });
    if (r?.ok) read(); else if (cur) marked = was;
  }

  const page = (q = "") => api(cur.root ? `${base()}/threads/${enc(cur.root)}?limit=${LIMIT}${q}` : `${base()}/stream?limit=50${q}`).catch(() => null);
  async function refresh() {
    if (!cur) return;
    drawChips();
    const mySeq = viewSeq, status = $("chat-status"), r = await page();
    if (mySeq !== viewSeq) return;
    if (!r) {
      if (msgs.length) { status.textContent = saved().textContent ? status.textContent : "No connection. Showing what was here."; return; }
      await showCopy(mySeq);
      return;
    }
    if (!r.ok) { status.textContent = r.status === 404 || r.status === 403 ? "This conversation isn't open to you, or it is gone." : `Can't read this (HTTP ${r.status}).`; return; }
    const j = await r.json().catch(() => null);
    if (mySeq !== viewSeq || !j) return;
    status.textContent = ""; saved().textContent = ""; savedNames.clear();
    const had = msgs; msgs = mergePage(msgs, j.messages); rootMsg = j.root ?? null;
    if (!ready) { ready = true; newFrom = j.readOffset ?? null; marked = j.readOffset ?? 0; }
    if (!had.length || msgs[0] !== had[0]) if (msgs[0]?.offset === [...(j.messages ?? [])].sort((a, b) => a.offset - b.offset)[0]?.offset) more = !!j.hasMore;
    paint();
    keepThread(false).then((r) => { if (r) showKeep(); });
  }
  async function earlier() {
    const first = msgs[0]; if (!first) return;
    const mySeq = viewSeq, r = await page(`&beforeOffset=${first.offset}`), j = r?.ok ? await r.json().catch(() => null) : null;
    if (mySeq !== viewSeq) return;
    if (!j) return toast("Can't load earlier messages right now.");
    msgs = [...(j.messages ?? []).filter((m) => m.offset < first.offset).sort((a, b) => a.offset - b.offset), ...msgs]; more = !!j.hasMore; paint();
  }

  async function send(e) {
    e?.preventDefault();
    if (!cur || sending) return;
    if (attachments.some((a) => a.status === "uploading")) { $("chat-status").textContent = "Wait for the upload to finish."; return; }
    const input = $("chat-input"), mySeq = viewSeq;
    const body = composeMessage(input.value, people, attachments, hostName, cur.space);
    if (!body) return input.focus(); // nothing to send yet: put the cursor where the words go
    sending = true; $("chat-send").disabled = true;
    // Everything written goes through the outbox when there is one: one key, so a lost answer never posts it twice.
    const o = waiting ? await sendOnce(waiting, { kind: "message", thread: cur.root ? `${cur.space}/${cur.root}` : cur.space, text: body }) : null;
    const r = o ? (o.state === "sent" || o.state === "waiting" ? { ok: true, waiting: o.state === "waiting" } : { ok: false, why: o.state === "refused" ? `Not sent: ${o.reason}` : `Not kept: ${o.error}` }) : await post(`${base()}/messages`, { ...(cur.root ? { threadRoot: cur.root } : {}), body, actingMode: "direct" });
    sending = false;
    if (mySeq !== viewSeq) return renderAttachments(); // moved on meanwhile: the draft there is not ours to clear
    if (r?.ok) {
      input.value = ""; keep(); grow(); suggest();
      attachments = attachments.filter((a) => a.status === "error");
      $("chat-status").textContent = r.waiting ? "Waiting to send. It goes once, when the signal is back." : ""; newFrom = null;
      $("chat-msgs").scrollTop = $("chat-msgs").scrollHeight;
      refresh();
    } else $("chat-status").textContent = r?.why ? `${/[.!?]$/.test(r.why) ? r.why : `${r.why}.`} Your text is still here.` : r ? `Not sent (HTTP ${r.status}). Your text is still here.` : "Not sent: no connection. Your text is still here.";
    renderAttachments();
  }
  function grow() { const i = $("chat-input"); i.style.height = "auto"; i.style.height = `${Math.min(160, i.scrollHeight + 2)}px`; }

  return {
    async open(t, back) {
      const same = cur && cur.space === t.space && cur.root === t.root;
      if (!same) {
        viewSeq++;
        attachments = []; msgs = []; rootMsg = null; more = false; drawn = ""; newFrom = null; marked = 0; ready = false; opened.clear();
        $("chat-msgs").replaceChildren(el("li", "empty", "Reading…"));
        if (cur?.space !== t.space) clearImages();
      }
      cur = t;
      renderAttachments();
      $("chat-back").href = back; $("chat-rowboat").href = `#/r/${org}/s/${t.space}${t.root ? `/t/${t.root}` : ""}`; $("chat-files").href = filesHref(t.space) || "#/spaces";
      const input = $("chat-input"); try { input.value = sessionStorage.getItem(draftKey()) ?? ""; } catch { input.value = ""; } input.placeholder = t.root ? "Reply" : "Message"; grow(); suggest();
      heading(); drawChips(); saved().textContent = ""; showKeep();
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden) refresh(); }, 8000);
      const mySeq = viewSeq;
      if (!me) { const r = await api("/v1/me").catch(() => null); me = r?.ok ? (await r.json().catch(() => null))?.member?.id ?? null : null; }
      refresh(); await loadMembers();
      if (mySeq === viewSeq && cur) { heading(); drawChips(); if (ready) paint(); }
    },
    close() {
      talk?.cancel(); listen?.stop();
      if (!cur) return;
      clearInterval(timer);
      viewSeq++;
      cur = null; attachments = []; msgs = []; drawn = "";
      clearImages();
    },
    init() {
      const input = $("chat-input");
      // A tap on a button in the dock must not take the keyboard away: the page would move under the finger and miss it.
      document.querySelector(".chat-dock").addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
      $("chat-form").addEventListener("submit", send);
      keepBtn()?.addEventListener("click", toggleKeep);
      talk = createTalk({ api: host, area: input, say: (t) => { $("chat-status").textContent = t; } }); $("chat-talk").replaceWith(talk.button);
      input.addEventListener("input", () => { keep(); grow(); suggest(); });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover:hover) and (pointer:fine)").matches) send(e); });
      $("chat-plus").addEventListener("click", () => { const box = $("chat-attach"); box.hidden = !box.hidden; $("chat-plus").setAttribute("aria-expanded", String(!box.hidden)); });
      $("chat-msgs").addEventListener("scroll", () => mark(), { passive: true });
      document.addEventListener("visibilitychange", () => { if (!document.hidden && cur) refresh().then(mark); });
      for (const id of ["chat-file-camera", "chat-file-photo", "chat-file-any"]) $(id)?.addEventListener("change", addFiles);
    },
  };
}
