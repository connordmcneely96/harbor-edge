// Source facts (638Y): what a link really is, read by code, so cards and specs build on facts instead of guesses.
//
// The 5 Nov audit found specs that invented their subject: an npm package that doesn't exist ("matt-pocock-skills")
// for a folder of agent skills, an adapter around a skill that installs with one command, a "CSS framework" from a
// sign-in page's stylesheet. The fix is to read the source the way a person would and write down what it is:
//   - a GitHub repo is read through the GitHub API (description, license, README, files, SKILL.md folders,
//     package.json name, install commands in the README), never from its HTML;
//   - a page that is only a sign-in wall, or only CSS/JS, is not content.
// Everything here is deterministic. The model is told to name only what these facts show, and the spec gate
// (spec.ts) refuses a spec that names a package the facts and the target repo don't show.

export type SourceKind =
  | "agent-skill" // folders of SKILL.md: adopt by vendoring the files, never wrap them
  | "mcp-server"
  | "package" // a published library or CLI (package.json, pyproject, go.mod)
  | "repo" // other code
  | "github-org"
  | "page"
  | "sign-in-wall"
  | "code-dump" // a page whose text is mostly CSS or JS (an app shell)
  | "upload";

export type SourceFacts = {
  kind: SourceKind;
  /** owner/name for a GitHub repo. */
  repo?: string;
  description?: string;
  license?: string;
  /** Package names the source itself declares (package.json name, pyproject name, go module). */
  packages: string[];
  /** Install or run commands found in the README, verbatim. */
  install: string[];
  /** Skill folder names (each holds a SKILL.md). */
  skills: string[];
  /** A few top-level paths, for orientation. */
  files: string[];
  /** Where it can run: "local" when it is a stdio MCP server or a CLI binary. */
  runs?: "local" | "anywhere";
  /** The README or page text, trimmed: what the spec writer reads. */
  excerpt: string;
};

const GH_HOST = /^(?:www\.)?github\.com$/i;
const RESERVED = new Set(["orgs", "topics", "features", "marketplace", "settings", "login", "sponsors", "collections", "explore", "about", "pricing"]);

/** "https://github.com/a/b/tree/main/x" → { owner: "a", name: "b" }; an org page → { owner: "a" }. */
export function githubTarget(url: string): { owner: string; name?: string } | null {
  try {
    const u = new URL(url);
    if (!GH_HOST.test(u.hostname)) return null;
    const [owner, name] = u.pathname.split("/").filter(Boolean);
    if (!owner || RESERVED.has(owner.toLowerCase())) return null;
    return name ? { owner, name: name.replace(/\.git$/, "") } : { owner };
  } catch {
    return null;
  }
}

/** Install and run lines from a README's code blocks: npm/npx/pnpm/yarn/bun, pip/uv, go, cargo, brew, curl | sh, docker. */
export function installLines(readme: string): string[] {
  const out: string[] = [];
  for (const block of readme.matchAll(/```[\w-]*\n([\s\S]*?)```/g)) {
    for (const raw of block[1]!.split("\n")) {
      const line = raw.replace(/^\s*\$\s*/, "").trim();
      if (/^(npx|npm (i|install|add)|pnpm (add|dlx|i)|yarn (add|dlx)|bunx?|pip3? install|uvx?|go (install|get)|cargo install|brew install|docker (run|pull)|curl .*\|\s*(ba)?sh|claude (plugin|mcp))\b/.test(line)) out.push(line.slice(0, 200));
    }
  }
  return [...new Set(out)].slice(0, 8);
}

/** Packages an install line would add: "npm i -D foo @a/b" → ["foo", "@a/b"]; "npx skills add a/b" → ["skills"]. */
export function packagesIn(line: string): string[] {
  const m = line.match(/^(?:npm (?:i|install|add)|pnpm add|yarn add|bun add|pip3? install|cargo install|brew install|go (?:install|get))\s+(.+)$/);
  if (m) return m[1]!.split(/\s+/).filter((t) => t && !t.startsWith("-") && !/^[<>|&]/.test(t)).map(bare).filter(Boolean);
  const x = line.match(/^(?:npx|pnpm dlx|yarn dlx|bunx|uvx)\s+(?:-y\s+)?(@?[\w./-]+(?:@[\w.^~-]+)?)/);
  return x ? [bare(x[1]!)] : [];
}

/** "@a/b@1.2" → "@a/b"; "foo@^2" → "foo". */
function bare(t: string): string {
  return t.startsWith("@") ? t.replace(/^(@[^@]+)@.*$/, "$1") : t.replace(/@.*$/, "");
}

/** True when a page's text is a login screen with nothing else of substance. */
export function isSignInWall(title: string, text: string): boolean {
  const t = `${title} ${text}`.toLowerCase();
  const wall = /\b(sign in|log in|login|sign up to continue|continue with google|create an account)\b/.test(t);
  return wall && text.replace(/\s+/g, " ").trim().length < 1500;
}

/** True when most of a page's "text" is CSS or JS (an app shell that renders in the browser). */
export function isCodeDump(text: string): boolean {
  const s = text.slice(0, 6000);
  if (s.length < 200) return false;
  const code = (s.match(/[{};]|:\s*[\w#-]+;|=>|function\s*\(|var\(--/g) ?? []).length;
  const words = (s.match(/\b[a-z]{3,}\b/gi) ?? []).length;
  return code / Math.max(1, words) > 0.35;
}

type Get = (path: string) => Promise<unknown>;

/** Read a GitHub repo or org through the API. `get` is a GitHub API GET ("/repos/a/b" → JSON). */
export async function githubFacts(target: { owner: string; name?: string }, get: Get): Promise<SourceFacts | null> {
  if (!target.name) {
    const repos = (await get(`/orgs/${target.owner}/repos?sort=updated&per_page=12`).catch(() => get(`/users/${target.owner}/repos?sort=updated&per_page=12`)).catch(() => [])) as { name: string; description?: string | null; stargazers_count?: number; archived?: boolean }[];
    if (!Array.isArray(repos) || !repos.length) return null;
    const top = repos.filter((r) => !r.archived).sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0)).slice(0, 10);
    return { kind: "github-org", packages: [], install: [], skills: [], files: top.map((r) => r.name), excerpt: top.map((r) => `- ${target.owner}/${r.name}: ${r.description ?? ""}`).join("\n") };
  }
  const full = `${target.owner}/${target.name}`;
  const meta = (await get(`/repos/${full}`).catch(() => null)) as { description?: string | null; license?: { spdx_id?: string } | null; default_branch?: string } | null;
  if (!meta) return null;
  const tree = (await get(`/repos/${full}/git/trees/${meta.default_branch ?? "HEAD"}?recursive=1`).catch(() => ({ tree: [] }))) as { tree?: { path: string; type: string }[] };
  const paths = (tree.tree ?? []).filter((t) => t.type === "blob").map((t) => t.path);
  const readmeRaw = (await get(`/repos/${full}/readme`).catch(() => null)) as { content?: string } | null;
  const readme = readmeRaw?.content ? decodeB64(readmeRaw.content) : "";
  const skills = [...new Set(paths.filter((p) => /(^|\/)SKILL\.md$/.test(p)).map((p) => p.split("/").slice(-2, -1)[0] || target.name!))];
  const packages: string[] = [];
  if (paths.includes("package.json")) {
    const pj = (await get(`/repos/${full}/contents/package.json`).catch(() => null)) as { content?: string } | null;
    try {
      const name = pj?.content ? (JSON.parse(decodeB64(pj.content)) as { name?: string; private?: boolean }) : null;
      if (name?.name && !name.private) packages.push(name.name);
    } catch { /* not JSON */ }
  }
  const install = installLines(readme);
  const mcp = /\bmcp server\b/i.test(readme) || /\bmodelcontextprotocol\b/.test(readme);
  const stdio = /\bstdio\b/i.test(readme);
  const kind: SourceKind = skills.length ? "agent-skill" : mcp ? "mcp-server" : packages.length || paths.some((p) => /^(pyproject\.toml|setup\.py|go\.mod|Cargo\.toml)$/.test(p)) ? "package" : "repo";
  return {
    kind, repo: full, description: meta.description ?? "", license: meta.license?.spdx_id && meta.license.spdx_id !== "NOASSERTION" ? meta.license.spdx_id : undefined,
    packages, install, skills: skills.slice(0, 60),
    files: [...new Set(paths.map((p) => p.split("/")[0]!))].slice(0, 25),
    runs: mcp && stdio ? "local" : undefined,
    excerpt: readme.slice(0, 8000),
  };
}

function decodeB64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Facts for an ordinary web page, from what intake fetched. */
export function pageFacts(title: string, text: string): SourceFacts {
  const kind: SourceKind = isSignInWall(title, text) ? "sign-in-wall" : isCodeDump(text) ? "code-dump" : "page";
  const mcp = /\bmcp server\b/i.test(text) && /\bstdio\b/i.test(text);
  return { kind, packages: [], install: installLines(text.replace(/\s{2,}/g, "\n")), skills: [], files: [], runs: mcp ? "local" : undefined, excerpt: kind === "page" ? text.slice(0, 6000) : "" };
}

/** The block both models read. Short, factual, and the only names they may use. */
/**
 * How we adopt a source, decided by code from its facts (639D). The model writes the spec inside this mode.
 * 9 Nov audit of 18 shipped links: 4 were skill packs (Scrapling, api-anything, EveryApp…) that became wrappers or
 * one-line registry entries; pages became invented code. The cheapest real value comes first.
 */
export type AdoptMode = "vendor-skills" | "connect-mcp" | "use-package" | "connect-instance" | "learn-from" | "pick-project" | "none";
export function adoptMode(f: SourceFacts | null | undefined): { mode: AdoptMode; how: string } {
  if (!f) return { mode: "learn-from", how: "No facts were read. Build only what the card proposes, in a named place in this repo, or keep it as a reference note." };
  const files = f.files.map((x) => x.toLowerCase());
  const selfHosted = files.some((x) => /^(dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/.test(x)) || f.install.some((l) => /\bdocker (run|compose|pull)\b/.test(l))
    || (files.some((x) => /^(pyproject\.toml|setup\.py|requirements\.txt)$/.test(x)) && !files.includes("package.json"));
  if (f.kind === "sign-in-wall" || f.kind === "code-dump" || f.kind === "upload") return { mode: "none", how: "Nothing was readable. Don't spec code; ask for a note or skip." };
  if (f.kind === "github-org") return { mode: "pick-project", how: "Pick ONE project from the organization that serves the card, and adopt that project by its own mode." };
  if (f.skills.length) return { mode: "vendor-skills", how: `Vendor its SKILL.md folder(s) (${f.skills.slice(0, 6).join(", ")}) byte-identical at a pinned commit into .claude/skills/, keep the license, record the pin. Builders use skills directly. No wrapper, route, registry node or package.` };
  if (f.kind === "mcp-server") return { mode: "connect-mcp", how: "Connect it as an MCP tool where it can run (a config entry naming its endpoint or command, and one test that lists its tools). Never reimplement it." };
  if (selfHosted) return { mode: "connect-instance", how: "It's a self-hosted app (Docker or Python), and a Cloudflare Worker can't run it. Either connect to a running instance (a URL setting plus one read-only call, with a test) or keep it as a reference note. Running it needs Connor." };
  if (f.kind === "package" && f.packages.length) return { mode: "use-package", how: `Use the published package (${f.packages.join(", ")}) as a dependency, called from one named place in this repo, with a test that calls it.` };
  return { mode: "learn-from", how: "It's reading material or code to learn from. Build only the concrete thing the card proposes, in a named place in this repo, with a test, or keep it as a reference note (takeaways in the garden, no code)." };
}

export function factsBlock(f: SourceFacts | undefined | null): string {
  if (!f) return "";
  const what: Record<SourceKind, string> = {
    "agent-skill": "an AGENT SKILL collection (SKILL.md folders). Adopt it by vendoring the SKILL.md folders at a pinned commit, keeping the license. Do not wrap it in an adapter, route, registry node or package.",
    "mcp-server": "an MCP SERVER. The useful step is connecting it as a tool (where it can run), not rebuilding it.",
    package: "a published PACKAGE or CLI. Use it as a dependency or command; don't reimplement it.",
    repo: "a code REPOSITORY.",
    "github-org": "a GitHub ORGANIZATION with several projects. Pick one specific project; never \"integrate the whole org\".",
    page: "a web PAGE.",
    "sign-in-wall": "a SIGN-IN page: nothing was readable.",
    "code-dump": "an app shell: only CSS/JS was readable, no content.",
    upload: "an uploaded FILE: its contents were not read.",
  };
  return [
    "SOURCE FACTS (read by code, not a model; name only packages, commands, files and APIs that appear here, in the excerpt or in the target repo):",
    `- It is ${what[f.kind]}`,
    f.repo && `- Repo: ${f.repo}${f.license ? ` · license ${f.license}` : " · no license found"}`,
    f.description && `- Description: ${f.description}`,
    f.skills.length ? `- Skills (${f.skills.length}): ${f.skills.join(", ")}` : "",
    f.packages.length ? `- Packages it declares: ${f.packages.join(", ")}` : "- Packages it declares: none",
    f.install.length ? `- Install/run commands in its README:\n${f.install.map((l) => `    ${l}`).join("\n")}` : "",
    f.runs === "local" && "- Runs locally (stdio MCP server or CLI): it cannot run inside a Cloudflare Worker.",
    f.files.length ? `- Top-level: ${f.files.join(", ")}` : "",
    `- ADOPTION MODE (decided by code; write the spec inside it): ${adoptMode(f).mode}. ${adoptMode(f).how}`,
  ].filter(Boolean).join("\n");
}

/** Every package a draft would add, from install lines and "add the X dependency" phrasing. */
export function packagesNamed(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split(/\n|;|`/)) for (const p of packagesIn(line.trim())) out.add(p);
  for (const m of text.matchAll(/\b(?:add|install|depend on|import)\s+(?:the\s+)?[`"']?(@?[a-z0-9][\w.-]*(?:\/[\w.-]+)?)[`"']?\s+(?:npm\s+)?(?:package|dependency|library)\b/gi)) out.add(m[1]!);
  for (const m of text.matchAll(/\bfrom\s+["'](@?[a-z0-9][\w.-]*(?:\/[\w.-]+)?)["']/g)) if (!m[1]!.startsWith(".")) out.add(m[1]!);
  return [...out].filter((p) => !/^node:/.test(p) && !/^(cloudflare:workers|cloudflare:test)$/.test(p));
}
