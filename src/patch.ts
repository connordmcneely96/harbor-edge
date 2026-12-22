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
}

/** Files and folders no patch may touch. */
const FORBIDDEN = [".github/", "setup.sh", "wrangler.toml", "harbor.config.env", "scripts/dispatch.mjs"];

const isPatchText = (s: string) => /^diff --git /m.test(s) || (/^--- \S/m.test(s) && /^\+\+\+ \S/m.test(s));

/** Find a patch: a fenced block that holds one, else a raw `diff --git` run to the end of the message. */
export function extractPatch(body: string): ParsedPatch | null {
  const text = body.replace(/\r\n/g, "\n");
  const fence = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\2[`~]*[ \t]*$/gm;
  for (const m of text.matchAll(fence)) {
    if (!isPatchText(m[3]!)) continue;
    const patch = m[3]! + "\n";
    const rest = text.slice(0, m.index) + "\n[patch]\n" + text.slice(m.index! + m[0].length);
    return { patch, rest, paths: patchPaths(patch) };
  }
  const at = text.search(/^diff --git /m);
  if (at < 0) return null;
  const patch = text.slice(at).replace(/\s*$/, "\n");
  return { patch, rest: `${text.slice(0, at)}\n[patch]\n`, paths: patchPaths(patch) };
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
export function refusePatch(paths: string[]): string | null {
  if (!paths.length) return "I can't tell which files this patch changes, so I won't file it.";
  const why = paths.map(badPath).filter((x): x is string => !!x);
  return why.length ? `I won't build this patch: ${[...new Set(why)].join("; ")}. Patches may not touch .github/, setup.sh, wrangler.toml, harbor.config.env or scripts/dispatch.mjs, or any path outside the repo.` : null;
}

/** Which engine wrote the patch, from the author's name or the message text ("from Grok"). */
export function engineOf(authorName: string, text: string): Engine | null {
  for (const s of [authorName, text]) {
    const m = s.match(/\b(grok|gemini)\b/i);
    if (m) return m[1]!.toLowerCase() as Engine;
  }
  return null;
}

/** The train issue the patch closes: "Closes #N", "Fixes #N" or "train issue #N" in the words around the patch. */
export function trainIssue(text: string): number | null {
  const m = text.match(/\b(?:closes|fixes|resolves|train issue|issue)\s*:?\s*#(\d+)/i);
  return m ? Number(m[1]) : null;
}

/** A fence longer than any backtick run inside the patch, so the patch stays byte for byte. */
export function fenced(patch: string): string {
  const longest = Math.max(2, ...(patch.match(/`+/g) ?? []).map((r) => r.length));
  const f = "`".repeat(longest + 1);
  return `${f}diff\n${patch}${f}`;
}
