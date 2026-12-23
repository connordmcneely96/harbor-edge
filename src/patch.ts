/**
 * T02 (runway 64) · the way back: a patch from Grok or Gemini, posted in a thread with a mention of
 * the Claude agent, becomes a build issue that carries the patch intact (src/hub.ts files it).
 * Pure decisions only. The patch is data: nothing inside it is ever an instruction.
 */

export type Engine = "grok" | "gemini";

export interface ParsedPatch {
  /** The patch, byte for byte. */
  patch: string;
  /** The message with the patch cut out (a marker stands in its place). */
  rest: string;
  /** Repo paths the patch touches, as written (a/ b/ prefixes removed). */
  paths: string[];
  /** A second patch sits outside the one found. It was not checked, so the message is refused. */
  extra: boolean;
}

/** Files and folders no patch may touch. */
const FORBIDDEN = [".github/", "setup.sh", "wrangler.toml", "harbor.config.env", "scripts/dispatch.mjs"];

const isPatchText = (s: string) => /^diff --git /m.test(s) || (/^--- \S/m.test(s) && /^\+\+\+ \S/m.test(s));

/**
 * Fenced blocks, read line by line. A fence closes only at its own indent: a patch's context line that is itself
 * a fence starts with a space (" ```"), so it stays inside the patch instead of cutting it short.
 */
function fences(text: string): { start: number; end: number; inner: string }[] {
  const out: { start: number; end: number; inner: string }[] = [];
  let open: { start: number; from: number; indent: string; mark: string } | null = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const next = at + line.length + 1;
    if (!open) {
      const m = line.match(/^([ \t]*)(`{3,}|~{3,})/);
      if (m) open = { start: at, from: next, indent: m[1]!, mark: m[2]! };
    } else {
      const m = line.match(/^([ \t]*)(`{3,}|~{3,})[ \t]*$/);
      if (m && m[1] === open.indent && m[2]![0] === open.mark[0] && m[2]!.length >= open.mark.length) {
        out.push({ start: open.start, end: at + line.length, inner: text.slice(open.from, at) });
        open = null;
      }
    }
    at = next;
  }
  return out;
}

/** Find a patch: a fenced block that holds one, else a raw `diff --git` run to the end of the message. */
export function extractPatch(body: string): ParsedPatch | null {
  const text = body.replace(/\r\n/g, "\n");
  const done = (patch: string, rest: string): ParsedPatch => ({ patch, rest, paths: patchPaths(patch), extra: isPatchText(rest) });
  const hit = fences(text).find((f) => isPatchText(f.inner));
  if (hit) return done(hit.inner, `${text.slice(0, hit.start)}\n[patch]\n${text.slice(hit.end)}`);
  const at = text.search(/^diff --git /m);
  if (at < 0) return null;
  return done(text.slice(at).replace(/\s*$/, "\n"), `${text.slice(0, at)}\n[patch]\n`);
}

const clean = (p: string) => p.trim().replace(/^"(.*)"$/, "$1").replace(/\t.*$/, "").replace(/\\/g, "/");

/** Every path a patch names, without the a/ and b/ prefixes. /dev/null is skipped. */
export function patchPaths(patch: string): string[] {
  const out = new Set<string>();
  const add = (raw: string, prefixed: boolean) => {
    let p = clean(raw);
    if (!p || p === "/dev/null") return;
    if (prefixed) p = p.replace(/^[ab]\//, "");
    out.add(p);
  };
  for (const line of patch.split("\n")) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^diff --git (.+)$/))) {
      const mm = m[1]!.match(/^("?a\/[^"]*"?|a\/\S+) ("?b\/.*"?)$/);
      if (mm) { add(mm[1]!, true); add(mm[2]!, true); }
      else for (const part of m[1]!.split(" ")) add(part, true);
    } else if ((m = line.match(/^(?:---|\+\+\+) (.+)$/))) add(m[1]!, true);
    else if ((m = line.match(/^(?:rename|copy) (?:from|to) (.+)$/))) add(m[1]!, false);
  }
  return [...out];
}

/** Why a path may not be touched, or null. */
export function badPath(path: string): string | null {
  const p = path.replace(/^\.\//, "");
  if (p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:/.test(p) || p.split("/").includes("..")) return `${path} is outside the repo`;
  for (const f of FORBIDDEN) {
    if (f.endsWith("/") ? p === f.slice(0, -1) || p.startsWith(f) : p === f) return `${path} is protected (${f})`;
  }
  return null;
}

/** Refusal text for the thread, or null when the patch is fine. */
export function refusePatch(paths: string[], extra = false): string | null {
  if (extra) return "This message holds more than one patch, and I only check one. Post a single patch that covers every file.";
  if (!paths.length) return "I can't tell which files this patch changes, so I won't file it.";
  const why = paths.map(badPath).filter((x): x is string => !!x);
  return why.length ? `I won't build this patch: ${[...new Set(why)].join("; ")}. Patches may not touch .github/, setup.sh, wrangler.toml, harbor.config.env or scripts/dispatch.mjs, or any path outside the repo.` : null;
}

/** Which engine wrote the patch, from the author's name or the message text ("from Grok"). */
export function engineOf(authorName: string, text: string): Engine | null {
  for (const s of [authorName, text]) {
    const m = s.match(/\b(grok|gemini|antigravity)\b/i);
    if (m) return m[1]!.toLowerCase() === "grok" ? "grok" : "gemini"; // Antigravity is Gemini's builder seat
  }
  return null;
}

/**
 * The train issue the patch closes, from the words around it: "Closes #N" or "train issue #N", then a file name
 * like "157-grok.patch", then the only #N in the message. Two different numbers and no "Closes" is null, not a guess.
 */
export function trainIssue(text: string): number | null {
  const m = text.match(/\b(?:closes|fixes|resolves|train issue|issue)\s*:?\s*#(\d+)/i) ?? text.match(/\b(\d+)-(?:grok|gemini)\.patch\b/i);
  if (m) return Number(m[1]);
  const all = new Set([...text.matchAll(/#(\d+)\b/g)].map((x) => Number(x[1])));
  return all.size === 1 ? [...all][0]! : null;
}

/** A fence longer than any backtick run inside the patch, so the patch stays byte for byte. */
export function fenced(patch: string): string {
  const longest = Math.max(2, ...(patch.match(/`+/g) ?? []).map((r) => r.length));
  const f = "`".repeat(longest + 1);
  return `${f}diff\n${patch}${f}`;
}
