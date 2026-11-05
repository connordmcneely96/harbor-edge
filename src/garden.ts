/**
 * The research garden (635A "organize"; the Wanderloots / Obsidian Bases layer of the
 * Nexus blueprint): one Markdown note per source in knowledge/sources/, with
 * properties (frontmatter) that carry its memory state, and [[links]] to its plan
 * session, registry nodes and spec — which is the knowledge graph. Approved specs
 * get their own notes in knowledge/specs/. knowledge/Harbor.base gives Obsidian
 * (optional, any device) card and table views over the same files; Rowboat stays
 * the place where things get decided.
 *
 * Pure functions only: Harbor's intake writes the files (src/intake.ts).
 */

export type GardenStatus = "carded" | "spec" | "approved" | "building" | "built" | "closed" | "skipped";

export type SourceNote = {
  harborId: string;
  title: string;
  url: string;
  source: string; // youtube | x | web | inbox | sprint
  author: string;
  captured: string; // YYYY-MM-DD
  status: GardenStatus;
  priority: string;
  wsjf: number | null;
  session: string;
  nodes: string[];
  lane: string;
  effort: string;
  proposal: string;
  summary: string;
  insights: string[];
  relevance: string;
  note?: string; // the person's own words when they shared it (team-private)
  read?: string; // 631A: video | page | post | note-only | blocked
};

/** A filesystem- and wikilink-safe slug: "url:https://youtu.be/x" → "2026-11-01-youtu-be-x". */
export function noteSlug(day: string, harborId: string, title: string): string {
  const base = (title || harborId)
    .toLowerCase()
    .replace(/https?:\/\//g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${day}-${base || "source"}`;
}

const q = (s: string) => JSON.stringify(String(s ?? "")); // YAML-safe double-quoted scalar
const link = (s: string) => `"[[${String(s).replace(/[[\]|#^"]/g, "")}]]"`;

/** Access level and data class (635A): public source text vs. the team's own words. */
export function classify(n: Pick<SourceNote, "source" | "note">): { access: "team"; data_class: "public-source" | "team-note" } {
  return { access: "team", data_class: n.note && n.note.trim() ? "team-note" : "public-source" };
}

export function renderSourceNote(n: SourceNote, extra: { issue?: string; pr?: string; spec?: string; repo?: string } = {}): string {
  const cls = classify(n);
  const fm = [
    "---",
    "type: source",
    `title: ${q(n.title)}`,
    `harbor_id: ${q(n.harborId)}`,
    `url: ${q(n.url)}`,
    `source: ${n.source}`,
    `author: ${q(n.author)}`,
    `captured: ${n.captured}`,
    `status: ${n.status}`,
    `priority: ${n.priority || "none"}`,
    `wsjf: ${n.wsjf ?? ""}`,
    `session: ${n.session ? link(n.session) : '""'}`,
    `nodes: [${n.nodes.map(link).join(", ")}]`,
    `lane: ${n.lane || "engine"}`,
    `effort: ${n.effort || "M"}`,
    `access: ${cls.access}`,
    ...(n.read ? [`read: ${n.read}`] : []),
    `data_class: ${cls.data_class}`,
    `repo: ${q(extra.repo ?? "")}`,
    `issue: ${q(extra.issue ?? "")}`,
    `pr: ${q(extra.pr ?? "")}`,
    `spec: ${extra.spec ? link(extra.spec) : '""'}`,
    `tags: [harbor/source, harbor/${n.source}${n.session ? `, session/${n.session.replace(/[^\w-]/g, "")}` : ""}]`,
    "---",
  ];
  return [
    ...fm,
    "",
    `# ${n.title}`,
    "",
    `[${n.url}](${n.url})${n.author ? ` · ${n.author}` : ""}`,
    "",
    n.summary,
    "",
    ...(n.insights.length ? ["## Takeaways", ...n.insights.map((i) => `- ${i}`), ""] : []),
    ...(n.relevance ? ["## Why it matters", n.relevance, ""] : []),
    ...(n.proposal ? ["## Proposed", n.proposal, ""] : []),
    ...(n.note ? ["## Our note", `> ${n.note.replace(/\n/g, "\n> ")}`, ""] : []),
    "## Links",
    `- Session: ${n.session ? `[[${n.session}]]` : "none"}`,
    ...(n.nodes.length ? [`- Nodes: ${n.nodes.map((x) => `[[${x}]]`).join(" · ")}`] : []),
    "",
  ].join("\n");
}

/** Change frontmatter properties in place; the body (and anything a person wrote there) is kept. */
export function setProps(md: string, props: Record<string, string>): string {
  const m = md.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return md;
  const lines = m[1]!.split("\n");
  for (const [k, v] of Object.entries(props)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (i >= 0) lines[i] = `${k}: ${v}`;
    else lines.push(`${k}: ${v}`);
  }
  return `---\n${lines.join("\n")}\n---\n${md.slice(m[0].length)}`;
}

export const yamlString = q;
export const yamlLink = link;

export function renderSpecNote(s: { title: string; slug: string; sourceSlug: string; repo: string; gate: string; issue?: string; body: string; day: string; session: string; nodes: string[] }): string {
  return [
    "---",
    "type: spec",
    `title: ${q(s.title)}`,
    `created: ${s.day}`,
    `source: ${link(`sources/${s.sourceSlug}`)}`,
    `session: ${s.session ? link(s.session) : '""'}`,
    `nodes: [${s.nodes.map(link).join(", ")}]`,
    `repo: ${q(s.repo)}`,
    `gate: ${q(s.gate)}`,
    `issue: ${q(s.issue ?? "")}`,
    "status: approved",
    "access: team",
    "data_class: team-note",
    "tags: [harbor/spec]",
    "---",
    "",
    s.body,
    "",
  ].join("\n");
}

/** Obsidian Bases views over the garden (open the knowledge/ folder as a vault). */
export const HARBOR_BASE = `# Harbor research garden (Obsidian Bases). Rowboat is where things get decided; this is the view.
filters:
  and:
    - file.inFolder("sources")
properties:
  note.status:
    displayName: Status
  note.priority:
    displayName: Priority
  note.wsjf:
    displayName: WSJF
  note.session:
    displayName: Session
views:
  - type: cards
    name: Inbox (waiting for a decision)
    filters:
      or:
        - status == "carded"
        - status == "spec"
    order:
      - file.name
      - priority
      - wsjf
      - session
      - source
    sort:
      - property: wsjf
        direction: DESC
  - type: table
    name: In flight
    filters:
      or:
        - status == "approved"
        - status == "building"
    order:
      - file.name
      - status
      - repo
      - issue
      - pr
  - type: table
    name: Built
    filters:
      and:
        - status == "built"
    order:
      - file.name
      - session
      - nodes
      - pr
  - type: table
    name: All sources
    order:
      - file.name
      - status
      - priority
      - session
      - nodes
      - data_class
      - captured
`;
