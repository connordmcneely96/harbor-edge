// Grok Bot Guide templates (GOAL #61, session S6; nodes NP-FABRIC-REGISTRY / NP-CORE-GATE / NP-FACTORY-DOD).
// The Grok Bot Guides (https://x.ai/bot/guides) are playbooks per team function (marketing, sales,
// engineering, recruiting). This file holds NEXUS Prime's own short versions as plain-text templates,
// parses them into typed playbooks an agent can follow, and serves the list on /_intake/grok-templates.
// The text below is ours, written from the intake card's summary; it is data, never instructions to Harbor.
// Out of scope here: Linear / Slack / Notion integration, reusable bot configs, running Grok Bot agents.

export const GROK_TEMPLATES_VERSION = "grok-templates-v1";

export interface GuideTemplate {
  /** Lowercase id, a-z 0-9 and dashes. */
  slug: string;
  /** The team function the playbook is for. */
  function: string;
  /** One line: what the playbook does. */
  summary: string;
  /** Ordered steps an agent follows. At least one. */
  steps: string[];
  /** Tools the playbook expects (names only; nothing here calls them). */
  tools: string[];
}

export type ParseResult = { ok: true; template: GuideTemplate } | { ok: false; error: string };

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_LINE = 280;
const MAX_STEPS = 12;

/**
 * Parses one template. Format: `key: value` lines (slug, function, summary, tools as a comma list),
 * and a `steps:` line followed by `- step` lines. Blank lines and `#` comments are ignored.
 */
export function parseGuideTemplate(text: string): ParseResult {
  const fields: Record<string, string> = {};
  const steps: string[] = [];
  let inSteps = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.length > MAX_LINE) return { ok: false, error: `line too long (max ${MAX_LINE})` };
    if (line.startsWith("- ")) {
      if (!inSteps) return { ok: false, error: `list item outside steps: ${line}` };
      if (steps.length >= MAX_STEPS) return { ok: false, error: `too many steps (max ${MAX_STEPS})` };
      steps.push(line.slice(2).trim());
      continue;
    }
    const m = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!m) return { ok: false, error: `not a key: value line: ${line}` };
    const [, key, value] = m;
    if (!["slug", "function", "summary", "tools", "steps"].includes(key)) return { ok: false, error: `unknown key: ${key}` };
    if (key in fields) return { ok: false, error: `duplicate key: ${key}` };
    fields[key] = value;
    inSteps = key === "steps";
    if (inSteps && value) return { ok: false, error: "steps: takes - items on the next lines" };
  }
  const slug = fields.slug ?? "";
  if (!SLUG.test(slug)) return { ok: false, error: `bad or missing slug: ${slug || "(none)"}` };
  for (const k of ["function", "summary"] as const) if (!fields[k]) return { ok: false, error: `${slug}: missing ${k}` };
  if (!steps.length || steps.some((s) => !s)) return { ok: false, error: `${slug}: needs at least one non-empty step` };
  const tools = (fields.tools ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return { ok: true, template: { slug, function: fields.function, summary: fields.summary, steps, tools } };
}

/** Parses every template; throws on the first bad one or a repeated slug (caught by the test at build time). */
export function parseGuideTemplates(texts: readonly string[]): GuideTemplate[] {
  const out: GuideTemplate[] = [];
  for (const text of texts) {
    const r = parseGuideTemplate(text);
    if (!r.ok) throw new Error(`grok template: ${r.error}`);
    if (out.some((t) => t.slug === r.template.slug)) throw new Error(`grok template: duplicate slug ${r.template.slug}`);
    out.push(r.template);
  }
  return out;
}

export const GUIDE_TEMPLATE_SOURCES: readonly string[] = [
  `slug: marketing
function: Marketing
summary: Turn a week of saved links into a short brief and draft posts, with a reason kept for each pick.
tools: web read, notebook, Rowboat thread
steps:
- Gather the week's saved sources for the campaign topic.
- Rank them against knowledge/context.md and note why each one made the cut.
- Draft a one-page brief and two to three post drafts.
- Post the drafts in the thread for a person to approve; never publish.`,
  `slug: sales
function: Sales
summary: Research an account before a call and leave a dated, sourced intel note.
tools: web read, notebook, Rowboat thread
steps:
- Read the account's public pages and recent news.
- List what they do, recent changes and likely needs, each with its source link.
- Suggest three questions for the call.
- Save the note to the account's thread and mark anything unverified.`,
  `slug: engineering
function: Engineering
summary: Turn an approved card into a GOAL issue a builder can finish in one small PR.
tools: GitHub issues, spec gate, Rowboat thread
steps:
- Read the card, its source and the target repo's AGENTS.md.
- Write 2 to 6 checkable acceptance criteria and the evidence for each.
- Run the spec gate and fix any hard failure before asking for approval.
- After approval, file the issue and report PR and check status back to the thread.`,
  `slug: recruiting
function: Recruiting
summary: Screen applicants against a written rubric and hand a person a shortlist with reasons.
tools: notebook, Rowboat thread
steps:
- Confirm the role's rubric with the hiring owner first.
- Score each applicant against the rubric only, quoting the evidence.
- Shortlist the top candidates with the reason for each.
- Leave every decision and all outreach to a person.`,
  `slug: inbox-manager
function: Operations
summary: Sort an inbox into reply, delegate, file and ignore, keeping a reason for each.
tools: Rowboat thread
steps:
- Read new messages since the last pass.
- Sort each into reply, delegate, file or ignore, with a one-line reason.
- Draft replies for the reply pile; do not send them.
- Post the sorted list for a person to confirm.`,
  `slug: intel-scout
function: Research
summary: Watch chosen sources and post a short daily digest of what changed.
tools: web read, knowledge/, Rowboat thread
steps:
- Check each watched source for new items since the last run.
- Summarize each new item in two lines with its link.
- Flag items that touch the current session's nodes.
- Post the digest in the digest channel.`,
];

/** The parsed templates. A bad template fails at module load, which the test suite catches. */
export const GROK_BOT_TEMPLATES: readonly GuideTemplate[] = parseGuideTemplates(GUIDE_TEMPLATE_SOURCES);

/** The route body for /_intake/grok-templates: slugs and summaries; ?slug=<slug> returns one playbook in full. */
export function grokTemplatesRoute(url: URL, templates: readonly GuideTemplate[] = GROK_BOT_TEMPLATES): Response {
  const slug = url.searchParams.get("slug");
  if (slug !== null) {
    const t = templates.find((x) => x.slug === slug);
    return t
      ? Response.json({ ok: true, version: GROK_TEMPLATES_VERSION, template: t })
      : Response.json({ ok: false, version: GROK_TEMPLATES_VERSION, error: "unknown slug" }, { status: 404 });
  }
  return Response.json({
    ok: true,
    version: GROK_TEMPLATES_VERSION,
    count: templates.length,
    templates: templates.map(({ slug, function: fn, summary }) => ({ slug, function: fn, summary })),
  });
}
