// Harbor chat pane (runway 29d/29e): read a Rowboat thread, reply, mention an agent, and attach files/camera/photos.
// The messages and files are Rowboat's own, accessed through Rowboat's API with the Harbor session (session.js), so
// both apps show one conversation and the same files. Decisions stay with reactions: this pane has no approve button.
// Text goes in through textContent only; images load via rowboatFetch + object URLs and clear when leaving the Space.

import { rowboatFetch } from "./session.js";
import { rich } from "./rich.js";
import { apiHostOf, attachmentMarkdown, blobApiUrl, filesHref, formatBytes, parseMessageParts, uploadBlob } from "./files.js";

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

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function hhmm(iso) { const d = new Date(iso); return Number.isNaN(+d) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }

export function createChat({ api: host, apex, org, $ }) {
  let cur = null, names = new Map(), engines = new Map(), agents = [], timer = 0, me = null, sending = false;
  let attachments = [], attachSeq = 0, viewSeq = 0;
  const imgUrls = new Map();
  const hostName = apiHostOf(host);
  const api = (path, init) => rowboatFetch({ api: host, apex }, path, init);

  function clearImages() {
    for (const v of imgUrls.values()) { if (typeof v === "string" && v.startsWith("blob:")) URL.revokeObjectURL(v); }
    imgUrls.clear();
  }

  function renderAttachments() {
    const box = $("chat-attachments");
    if (!box) return;
    box.replaceChildren();
    for (const a of attachments) {
      const label = a.status === "uploading"
        ? `Uploading ${a.name}…`
        : a.status === "error"
          ? `✕ ${a.name} (${a.error})`
          : `✕ ${a.name}${a.size ? ` · ${formatBytes(a.size)}` : ""}`;
      const b = el("button", `chip attach-chip${a.status === "error" ? " attach-err" : ""}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `Remove ${a.name}`);
      b.addEventListener("click", () => {
        attachments = attachments.filter((x) => x.id !== a.id);
        renderAttachments();
      });
      box.append(b);
    }
    const uploading = attachments.some((a) => a.status === "uploading");
    const sendBtn = $("chat-send");
    if (sendBtn) sendBtn.disabled = sending || uploading;
  }

  async function addFiles(e) {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length || !cur) return;
    const space = cur.space, mySeq = viewSeq;
    for (const file of files) {
      const id = ++attachSeq;
      const name = file.name || `photo-${Date.now()}.jpg`;
      const entry = { id, name, size: file.size || 0, status: "uploading" };
      attachments.push(entry);
      renderAttachments();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const blob = await uploadBlob(api, space, bytes, file.type || "application/octet-stream");
        if (mySeq !== viewSeq || cur?.space !== space) return;
        entry.status = "done";
        entry.blob = blob;
        entry.size = blob.size ?? entry.size;
      } catch (err) {
        if (mySeq !== viewSeq || cur?.space !== space) return;
        entry.status = "error";
        entry.error = err?.message || "failed";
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
    if (!r?.ok) {
      imgUrls.set(key, "failed");
      show(null, r?.status === 403 ? "Private image." : "Image unavailable.");
      return;
    }
    const obj = await r.blob();
    if (mySeq !== viewSeq) { imgUrls.delete(key); return; }
    const url = URL.createObjectURL(obj);
    imgUrls.set(key, url);
    show(url, "");
  }

  async function loadMembers() {
    if (agents.length) return;
    const r = await api("/v1/members").catch(() => null);
    if (!r?.ok) return;
    const { members } = await r.json().catch(() => ({}));
    names = new Map((members || []).map((m) => [m.id, m.displayName]));
    engines = new Map((members || []).map((m) => [m.id, engineOf(m)]));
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
    const mySeq = viewSeq;
    const status = $("chat-status");
    const r = await api(`/v1/spaces/${encodeURIComponent(cur.space)}/threads/${encodeURIComponent(cur.root)}?limit=${LIMIT}`).catch(() => null);
    if (mySeq !== viewSeq) return;
    if (!r) { status.textContent = "Signed out. Open Rowboat once, then come back."; return; }
    if (!r.ok) { status.textContent = `Can't read this thread (HTTP ${r.status}).`; return; }
    const thread = await r.json().catch(() => null);
    if (mySeq !== viewSeq) return;
    status.textContent = "";
    const list = $("chat-msgs"), stick = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    list.replaceChildren();
    for (const m of visible(thread)) {
      const mine = me && m.author?.memberId === me;
      const engine = engines.get(m.author?.memberId) || null;
      const li = el("li", `msg${mine ? " mine" : ""}${engine ? ` engine engine-${engine}` : ""}`);
      li.append(el("span", "who", `${names.get(m.author?.memberId) || "Someone"} · ${hhmm(m.postedAt)}`));
      for (const part of parseMessageParts(m.body, hostName)) {
        if (part.kind === "text") {
          const t = readable(part.text).trim();
          if (t) { const r = rich(t); r.classList.add("txt"); li.append(r); }
          for (const pr of pullLinks(t)) {
            const a = el("a", "msg-pr", `${pr.repo.split("/")[1]} #${pr.number}`);
            a.href = pr.url; a.target = "_blank"; a.rel = "noopener";
            li.append(a);
          }
        } else if (part.kind === "image") {
          const wrap = el("div", "msg-media");
          const link = el("a", "msg-img-link");
          link.href = blobApiUrl(host, part.spaceId, part.hash, { name: part.name }) || "#";
          link.target = "_blank"; link.rel = "noopener";
          const img = el("img", "msg-img");
          img.alt = part.name;
          if (part.width && part.height) { img.width = part.width; img.height = part.height; }
          img.hidden = true;
          const note = el("span", "hint", part.name);
          link.append(img);
          wrap.append(link, note);
          li.append(wrap);
          hydrateImage(img, note, part.spaceId, part.hash, mySeq);
        } else {
          const a = el("a", "msg-file", part.name);
          a.href = blobApiUrl(host, part.spaceId, part.hash, { name: part.name, download: true }) || "#";
          a.target = "_blank"; a.rel = "noopener"; a.setAttribute("download", part.name);
          li.append(a);
        }
      }
      const rx = (m.reactions || []).filter((x) => x.memberIds?.length).map((x) => `${x.emoji} ${x.memberIds.length}`).join("  ");
      if (rx) li.append(el("span", "rx", rx));
      list.append(li);
    }
    if (!list.children.length) list.append(el("li", "empty", "No messages yet."));
    if (stick) list.scrollTop = list.scrollHeight;
  }

  async function send(e) {
    e.preventDefault();
    if (!cur || sending) return;
    if (attachments.some((a) => a.status === "uploading")) { $("chat-status").textContent = "Wait for upload to finish."; return; }
    const input = $("chat-input");
    const body = composeMessage(input.value, agents, attachments, hostName, cur.space);
    if (!body) return;
    sending = true; $("chat-send").disabled = true;
    const r = await api(`/v1/spaces/${encodeURIComponent(cur.space)}/messages`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadRoot: cur.root, body, actingMode: "direct" }),
    }).catch(() => null);
    sending = false;
    if (r?.ok) {
      input.value = "";
      attachments = attachments.filter((a) => a.status === "error");
      renderAttachments();
      $("chat-status").textContent = "";
      refresh();
    } else {
      renderAttachments();
      $("chat-status").textContent = r ? `Not sent (HTTP ${r.status}). Your text is still here.` : "Not sent: signed out. Your text is still here.";
    }
  }

  return {
    open(t) {
      if (!cur || cur.space !== t.space || cur.root !== t.root) {
        viewSeq++;
        attachments = [];
        renderAttachments();
        if (cur?.space !== t.space) clearImages();
      }
      cur = t;
      $("chat-rowboat").href = `#/r/${org}/s/${t.space}/t/${t.root}`;
      const filesLink = $("chat-files");
      if (filesLink) filesLink.href = filesHref(t.space) || "#/bridge";
      refresh(); loadMembers().then(refresh);
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden) refresh(); }, 8000);
    },
    close() {
      clearInterval(timer);
      viewSeq++;
      cur = null;
      attachments = [];
      renderAttachments();
      clearImages();
    },
    init() {
      $("chat-form").addEventListener("submit", send);
      for (const id of ["chat-file-camera", "chat-file-photo", "chat-file-any"]) {
        $(id)?.addEventListener("change", addFiles);
      }
      api("/v1/me").then((r) => r?.ok && r.json()).then((j) => { me = j?.member?.id ?? null; }).catch(() => {});
    },
  };
}
