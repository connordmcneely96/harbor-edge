// Harbor files (runway 29e): attach files/camera/photos in the chat pane and browse a Space's files.
// Uses Rowboat's own storage contract at ROWBOAT_REF (a7f871ac549cffd4e2299fe67c3c3af2ee0a2eed):
//   PUT  /v1/spaces/:spaceId/blobs           raw bytes + x-blob-sha256 -> { blob }
//   GET  /v1/spaces/:spaceId/blobs/:hash     bytes (inline on cookie; ?name=&download=1)
//   GET  /v1/spaces/:spaceId/assets          { entries } (live Space files; private spaces return 403 to non-members)
//   POST /v1/spaces/:spaceId/assets          { path, blob, actingMode: "direct" }
//   GET  /v1/spaces/:spaceId/assets/:assetId { id, path, content, blob?, version }
// Text goes in through textContent only; images load through rowboatFetch + object URLs.

import { rowboatFetch } from "./session.js";

export const BLOB_HASH_RE = /^[0-9a-f]{64}$/;
export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const MAX_BYTES = 100 * 1024 * 1024; // Rowboat DEFAULT_MAX_BLOB_BYTES
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const TEXT_PREVIEW_CAP = 200_000;

export const isImageMime = (mime) => !!mime && String(mime).toLowerCase().startsWith("image/");

export function formatBytes(size) {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  let value = size, unit = "B";
  for (const u of ["KB", "MB", "GB"]) {
    if (value < 1024) break;
    value /= 1024;
    unit = u;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function apiHostOf(api) {
  try { return new URL(api).host; } catch { return ""; }
}

/** "#/files/<space>" -> { space }, or null. */
export function parseFilesHash(hash) {
  const m = /^#\/files\/([^/]+)$/.exec(hash || "");
  return m && ID.test(m[1]) ? { space: m[1] } : null;
}

export const filesHref = (space) => (ID.test(space || "") ? `#/files/${space}` : null);

/** Clean label for markdown links (no brackets or newlines). */
export const mdLabel = (name) => String(name || "").replace(/[\r\n[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "file";

/** Safe single-segment path for Rowboat's createAsset (no slashes, traversal, or control chars). */
export function safeAssetPath(name, mime = "", now = Date.now()) {
  let clean = String(name || "")
    .replace(/[\x00-\x1f\x7f/\\]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (!clean || clean === "." || clean === ".." || clean === "blob") {
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : isImageMime(mime) ? "jpg" : "bin";
    clean = `upload-${now}.${ext}`;
  }
  return clean;
}

/** Canonical Rowboat wire link (matches apps/x/apps/renderer/src/lib/spaces-presentation.ts). */
export function blobWireUrl(host, spaceId, hash, name, dims) {
  const parts = [];
  if (name) parts.push(`name=${encodeURIComponent(name)}`);
  if (dims?.width > 0 && dims?.height > 0) parts.push(`w=${dims.width}`, `h=${dims.height}`);
  return `https://${host}/s/${spaceId}/b/${hash}${parts.length ? `?${parts.join("&")}` : ""}`;
}

/** Canonical Rowboat markdown attachment line so both apps show the same file/image. */
export function attachmentMarkdown(host, spaceId, blob, name) {
  const dims = blob.width > 0 && blob.height > 0 ? { width: blob.width, height: blob.height } : undefined;
  const label = mdLabel(name);
  const url = blobWireUrl(host, spaceId, blob.hash, name || label, isImageMime(blob.mime) ? dims : undefined);
  return isImageMime(blob.mime) ? `![${label}](${url})` : `[${label}](${url})`;
}

/** Authenticated Harbor API URL for a blob's bytes. */
export function blobApiUrl(apiBase, spaceId, hash, { name, download = false } = {}) {
  if (!ID.test(spaceId || "") || !BLOB_HASH_RE.test(hash || "")) return null;
  const parts = [];
  if (name) parts.push(`name=${encodeURIComponent(name)}`);
  if (download) parts.push("download=1");
  return `${String(apiBase || "").replace(/\/+$/, "")}/v1/spaces/${encodeURIComponent(spaceId)}/blobs/${hash}${parts.length ? `?${parts.join("&")}` : ""}`;
}

/** Lowercase 64-char SHA-256 hex digest using Web Crypto. */
export async function sha256Hex(bytes, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new Error("SHA-256 unavailable in this browser (HTTPS required).");
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const buf = view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
    ? view.buffer
    : view.slice().buffer;
  const digest = await subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Phase 1 upload: PUT raw bytes with x-blob-sha256 to Rowboat's content-addressed store. */
export async function uploadBlob(api, spaceId, bytes, mime = "application/octet-stream", { subtle } = {}) {
  if (!ID.test(spaceId || "")) throw new Error("Invalid Space.");
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.byteLength > MAX_BYTES) throw new Error(`File is too large (max ${formatBytes(MAX_BYTES)}).`);
  const hash = await sha256Hex(data, subtle);
  const r = await api(`/v1/spaces/${encodeURIComponent(spaceId)}/blobs`, {
    method: "PUT",
    headers: { "content-type": mime || "application/octet-stream", "x-blob-sha256": hash },
    body: data,
  }).catch(() => null);
  if (!r) throw new Error("Signed out. Open Rowboat once, then come back.");
  if (r.status === 403) throw new Error("You don't have permission to upload to this Space.");
  if (r.status === 413) throw new Error(`File is too large (max ${formatBytes(MAX_BYTES)}).`);
  if (!r.ok) throw new Error(`Upload failed (HTTP ${r.status}).`);
  const json = await r.json().catch(() => null);
  if (!BLOB_HASH_RE.test(json?.blob?.hash || "")) throw new Error("Unexpected upload response.");
  return json.blob;
}

/** Split a message body into text and canonical Rowboat blob links for this org host only. Code regions stay literal. */
export function parseMessageParts(body, host) {
  const src = String(body || "");
  if (!host) return src ? [{ kind: "text", text: src }] : [];
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(!?)\\[([^\\]\\n]*)\\]\\(https://${escaped}/s/([0-9A-HJKMNP-TV-Z]{26})/b/([0-9a-f]{64})(?:\\?([^)\\s]*))?\\)`, "g");
  const out = [];
  const chunks = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk) continue;
    if (i % 2 === 1) { out.push({ kind: "text", text: chunk }); continue; }
    let last = 0;
    re.lastIndex = 0;
    for (let m = re.exec(chunk); m; m = re.exec(chunk)) {
      if (m.index > last) out.push({ kind: "text", text: chunk.slice(last, m.index) });
      const params = new URLSearchParams(m[5] || "");
      const width = Number(params.get("w")), height = Number(params.get("h"));
      const dims = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null;
      const name = params.get("name") || m[2] || "file";
      out.push({ kind: m[1] === "!" ? "image" : "file", name, spaceId: m[3], hash: m[4], ...(dims || {}) });
      last = m.index + m[0].length;
    }
    if (last < chunk.length) out.push({ kind: "text", text: chunk.slice(last) });
  }
  return out;
}

/** Live Space assets sorted by path (deleted trash entries excluded). */
export function liveAssets(entries) {
  return (entries || [])
    .filter((a) => a && a.id && a.path && a.state !== "deleted")
    .sort((a, b) => a.path.localeCompare(b.path));
}

export const spaceBadge = (s) => (s?.kind === "direct" ? "DM" : s?.visibility === "private" ? "Private" : "");

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function createFiles({ api: host, apex, org, $ }) {
  let cur = null, seq = 0, previewSeq = 0, previewUrl = null, backHref = "#/bridge", spaces = [];
  const api = (path, init) => rowboatFetch({ api: host, apex }, path, init);

  function revokePreview() {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  }

  function closePreview() {
    previewSeq++; // a slower file tapped earlier must not land in a newer preview
    revokePreview();
    $("files-preview").hidden = true;
    $("files-preview-name").textContent = "";
    $("files-preview-body").replaceChildren();
    $("files-preview-download").hidden = true;
  }

  function renderSpaceChips() {
    const box = $("files-spaces"); box.replaceChildren();
    if (spaces.length < 2) return;
    for (const s of spaces) {
      const tag = spaceBadge(s);
      const a = el("a", "chip", tag ? `🔒 ${s.name}` : s.name);
      a.href = filesHref(s.id) || "#/bridge";
      if (s.id === cur) a.setAttribute("aria-current", "page");
      box.append(a);
    }
  }

  function renderSpaceLabel() {
    const s = spaces.find((x) => x.id === cur);
    const label = $("files-space");
    if (!s) { label.textContent = "Files in this Space. Private Spaces show only to their members."; return; }
    const tag = spaceBadge(s);
    label.textContent = tag ? `${s.name} · ${tag} — visible only to members of this Space.` : `${s.name} — shared Space files (same storage as Rowboat).`;
  }

  async function openAsset(asset, mySeq) {
    closePreview();
    const mine = previewSeq, stale = () => mySeq !== seq || mine !== previewSeq;
    const preview = $("files-preview"), body = $("files-preview-body"), dl = $("files-preview-download");
    $("files-preview-name").textContent = asset.path;
    preview.hidden = false;
    if (asset.blob) {
      const dlUrl = blobApiUrl(host, cur, asset.blob.hash, { name: asset.path.split("/").pop() || asset.path, download: true });
      if (dlUrl) { dl.href = dlUrl; dl.hidden = false; }
      if (isImageMime(asset.blob.mime)) {
        body.append(el("p", "hint", "Loading image…"));
        const r = await api(blobApiUrl("", cur, asset.blob.hash) || `/v1/spaces/${encodeURIComponent(cur)}/blobs/${asset.blob.hash}`).catch(() => null);
        if (stale()) return;
        body.replaceChildren();
        if (!r?.ok) { body.append(el("p", "hint", r?.status === 403 ? "Private file: access denied." : `Could not load image (${r ? `HTTP ${r.status}` : "signed out"}).`)); return; }
        const obj = await r.blob();
        if (stale()) return;
        previewUrl = URL.createObjectURL(obj);
        const img = el("img", "msg-img");
        img.src = previewUrl;
        img.alt = asset.path;
        body.append(img);
        return;
      }
      body.append(el("p", "hint", `${asset.blob.mime} · ${formatBytes(asset.blob.size)} — tap Download to open.`));
      return;
    }
    body.append(el("p", "hint", "Loading file…"));
    const r = await api(`/v1/spaces/${encodeURIComponent(cur)}/assets/${encodeURIComponent(asset.id)}`).catch(() => null);
    if (stale()) return;
    body.replaceChildren();
    if (!r?.ok) { body.append(el("p", "hint", r?.status === 403 ? "Private file: access denied." : `Could not read file (${r ? `HTTP ${r.status}` : "signed out"}).`)); return; }
    const json = await r.json().catch(() => null);
    const text = String(json?.content ?? "");
    if (text.length > TEXT_PREVIEW_CAP) body.append(el("p", "hint", `Showing the first ${formatBytes(TEXT_PREVIEW_CAP)}. Open in Rowboat for the full file.`));
    body.append(el("pre", "file-text", text.slice(0, TEXT_PREVIEW_CAP)));
  }

  async function refresh(mySeq) {
    const status = $("files-status"), list = $("files-list");
    const r = await api(`/v1/spaces/${encodeURIComponent(cur)}/assets`).catch(() => null);
    if (mySeq !== seq) return;
    list.replaceChildren();
    if (!r) { status.textContent = "Signed out. Open Rowboat once, then come back."; return; }
    if (r.status === 403) { status.textContent = "This Space is private. Only its members can see its files."; return; }
    if (r.status === 404) { status.textContent = "Space not found."; return; }
    if (!r.ok) { status.textContent = `Could not load files (HTTP ${r.status}).`; return; }
    const json = await r.json().catch(() => null);
    const items = liveAssets(json?.entries);
    status.textContent = "";
    for (const a of items) {
      const li = document.createElement("li");
      const btn = el("button", "glass row file-row");
      btn.type = "button";
      const slash = a.path.lastIndexOf("/");
      const name = slash >= 0 ? a.path.slice(slash + 1) : a.path;
      const folder = slash >= 0 ? a.path.slice(0, slash) : "";
      const tag = a.blob ? (isImageMime(a.blob.mime) ? "IMG" : "FILE") : "DOC";
      const meta = [folder, a.blob ? formatBytes(a.blob.size) : `v${a.version}`, a.blob?.mime || ""].filter(Boolean);
      btn.append(el("span", "tag", tag), el("span", "title", name));
      const m = el("span", "meta");
      for (const part of meta) m.append(el("span", "", part));
      btn.append(m);
      btn.addEventListener("click", () => openAsset(a, mySeq));
      li.append(btn);
      list.append(li);
    }
    if (!list.children.length) list.append(el("li", "empty", "No files in this Space yet."));
  }

  async function loadSpaces(mySeq) {
    const r = await api("/v1/spaces?includeDirect=true").catch(() => null);
    if (mySeq !== seq || !r?.ok) return;
    const json = await r.json().catch(() => null);
    spaces = Array.isArray(json?.spaces) ? json.spaces : [];
    renderSpaceChips();
    renderSpaceLabel();
  }

  async function handleUpload(e) {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length || !cur) return;
    const space = cur, mySeq = seq, status = $("files-status");
    let ok = 0;
    for (const file of files) {
      const path = safeAssetPath(file.name, file.type);
      status.textContent = `Uploading ${path}…`;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const blob = await uploadBlob(api, space, bytes, file.type || "application/octet-stream");
        if (mySeq !== seq) return;
        const r = await api(`/v1/spaces/${encodeURIComponent(space)}/assets`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path, blob: blob.hash, actingMode: "direct" }),
        }).catch(() => null);
        if (!r) throw new Error("Signed out. Open Rowboat once, then come back.");
        if (r.status === 403) throw new Error("You don't have permission to add files to this Space.");
        if (!r.ok) throw new Error(`Could not save "${path}" (HTTP ${r.status}; that name may already exist).`);
        ok++;
      } catch (err) {
        if (mySeq !== seq) return;
        if (ok) await refresh(mySeq); // the ones before it were saved
        if (mySeq === seq) status.textContent = `${ok ? `Added ${ok}. ` : ""}${err?.message || "Upload failed."}`;
        return;
      }
    }
    if (mySeq === seq) {
      await refresh(mySeq);
      if (ok) status.textContent = `Added ${ok} file${ok === 1 ? "" : "s"}.`;
    }
  }

  return {
    open(space, back) {
      const mySeq = ++seq;
      cur = space;
      if (back) backHref = back;
      $("files-back").href = backHref;
      $("files-rowboat").href = `#/r/${org}/s/${encodeURIComponent(space)}`;
      $("files-list").replaceChildren();
      $("files-spaces").replaceChildren();
      $("files-status").textContent = "Loading files…";
      closePreview();
      renderSpaceLabel();
      loadSpaces(mySeq);
      refresh(mySeq);
    },
    close() {
      seq++;
      cur = null;
      spaces = [];
      closePreview();
      $("files-list").replaceChildren();
      $("files-spaces").replaceChildren();
    },
    init() {
      $("files-preview-close").addEventListener("click", closePreview);
      for (const id of ["files-upload-camera", "files-upload-photo", "files-upload-any"]) {
        $(id).addEventListener("change", handleUpload);
      }
    },
  };
}
