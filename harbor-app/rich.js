// Message text as people read it (runway 298): bold, code, lists, headings and links, built as nodes. Nothing from a message
// is ever treated as HTML, and only https links become links.
import { el } from "./progress.js";

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<>()\[\]"'`]+[^\s<>()\[\]"'`.,;:!?])/g;
export function inline(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1]) out.push(el("b", "", m[1]));
    else if (m[2]) out.push(el("code", "", m[2]));
    else { const a = el("a", "", m[3] ?? m[5].replace(/^https:\/\/(www\.)?/, "").slice(0, 60)); a.href = m[4] ?? m[5]; a.target = "_blank"; a.rel = "noopener noreferrer"; out.push(a); }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Paragraphs, lists and small headings. */
export function rich(text) {
  const box = el("div", "rich"); let list = null, para = null;
  for (const line of String(text ?? "").split("\n")) {
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line), head = /^#{1,4}\s+(.*)$/.exec(line);
    if (item) { para = null; if (!list) box.append(list = el(/^\s*\d/.test(line) ? "ol" : "ul")); const li = el("li"); li.append(...inline(item[1])); list.append(li); continue; }
    list = null;
    if (!line.trim()) { para = null; continue; }
    if (head) { para = null; const h = el("h4"); h.append(...inline(head[1])); box.append(h); continue; }
    if (para) para.append(el("br")); else box.append(para = el("p"));
    para.append(...inline(line.replace(/^>\s?/, "")));
  }
  return box;
}
