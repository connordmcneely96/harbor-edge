/**
 * Knowledge intake: X bookmarks + YouTube + Rowboat #inbox → Gemini cards →
 * a daily digest in Rowboat, knowledge/ in the repo, and (optionally) a Google
 * Doc that NotebookLM auto-syncs. A ✅ (or 👍 / 🚀) on a card from a person
 * turns it into a GitHub issue that Claude Code builds.
 *
 * One Durable Object owns all state (seen items, cards, cursors, X tokens), so
 * runs never overlap. The daily cron and /_intake/run only schedule an alarm;
 * the alarm does the work (alarms may run for minutes, a request may not).
 *
 * Routes (on the apex host, all but the X callback need ?key=HARBOR_INTERNAL_KEY):
 *   /_intake/status      what's configured, last run, counts
 *   /_intake/run         run now (results land in Rowboat in a few minutes)
 *   /_intake/x/login     connect your X account (bookmarks)
 *   /_intake/x/callback  X sends you back here
 */
import { DurableObject } from "cloudflare:workers";
import { getContainer } from "@cloudflare/containers";
import type { Env } from "./worker";

const INSTANCE = "harbor-primary";
const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const MAX_ITEMS_PER_RUN = 15;
const APPROVE = new Set(["✅", "👍", "🚀", "✔️"]);
const X_SCOPES = "tweet.read users.read bookmark.read offline.access";

type Source = "youtube" | "x" | "web";
type Candidate = { id: string; source: Source; url: string; title: string; author: string; text: string; note?: string };
type Card = {
  title: string;
  summary: string;
  insights: string[];
  relevance: string;
  proposal_kind: "feature" | "script" | "research" | "none";
  proposal_title: string;
  proposal_description: string;
  acceptance_criteria: string[];
  priority: "P0" | "P1" | "P2" | "skip";
  owner: "Engine" | "UI" | "Both";
};
type Msg = { id: string; author: { memberId: string }; body: string; offset: number; reactions?: { emoji: string; memberIds: string[] }[] };

const CARD_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    summary: { type: "STRING" },
    insights: { type: "ARRAY", items: { type: "STRING" } },
    relevance: { type: "STRING" },
    proposal_kind: { type: "STRING", enum: ["feature", "script", "research", "none"] },
    proposal_title: { type: "STRING" },
    proposal_description: { type: "STRING" },
    acceptance_criteria: { type: "ARRAY", items: { type: "STRING" } },
    priority: { type: "STRING", enum: ["P0", "P1", "P2", "skip"] },
    owner: { type: "STRING", enum: ["Engine", "UI", "Both"] },
  },
  required: ["title", "summary", "insights", "relevance", "proposal_kind", "proposal_title", "proposal_description", "acceptance_criteria", "priority", "owner"],
};

const DEFAULT_CONTEXT = `Team: two founders building on their phones with AI agents.
Workspace: self-hosted Rowboat Spaces (Harbor) on Cloudflare, repo harbor-edge.
MVP goal (sprint 01): a shared workspace where humans and agents collaborate in Spaces, agents point at GitHub repos, artifacts are reviewed on mobile, and research turns into sprints.
Umbrella program: NEXUS Prime — an AI business operating system for tech/engineering/STEM services (client acquisition, deliverable fulfillment, operations), Cloudflare-native.`;

const esc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
/** YYYY-MM-DD in the team's time zone, matching the digest's heading. */
const localDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
const list = (v?: string) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const PRI_ORDER = { P0: 0, P1: 1, P2: 2, skip: 3 } as const;
const ICON: Record<Source, string> = { youtube: "▶️", x: "𝕏", web: "🔗" };

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (const b of u) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64(s: string): string {
  const bin = atob(s.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1]! : null;
}
export function tweetId(url: string): string | null {
  const m = url.match(/(?:x|twitter)\.com\/[^/]+\/status(?:es)?\/(\d+)/);
  return m ? m[1]! : null;
}
export function parseFeed(xml: string): { videoId: string; title: string; author: string; published: string; description: string }[] {
  const out = [];
  for (const entry of xml.split("<entry>").slice(1)) {
    const pick = (re: RegExp) => esc(entry.match(re)?.[1]?.trim() ?? "");
    const videoId = pick(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    if (!videoId) continue;
    out.push({
      videoId,
      title: pick(/<title>([\s\S]*?)<\/title>/),
      author: pick(/<author>\s*<name>([\s\S]*?)<\/name>/),
      published: pick(/<published>([^<]+)<\/published>/),
      description: pick(/<media:description>([\s\S]*?)<\/media:description>/).slice(0, 1500),
    });
  }
  return out;
}

export class IntakeBrain extends DurableObject<Env> {
  private promoting = new Set<string>();

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY, source TEXT, url TEXT, title TEXT, author TEXT, created_at INTEGER,
        status TEXT, priority TEXT, card TEXT, space_id TEXT, message_id TEXT, root_id TEXT, issue INTEGER)`);
      this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS items_msg ON items(message_id)`);
    });
  }

  // ── entry points ───────────────────────────────────────────────────────────

  /** Cron and /_intake/run: schedule the run; the alarm does the work. */
  async schedule(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + 1_000);
  }

  async alarm(): Promise<void> {
    const started = Date.now();
    const log: string[] = [];
    try {
      await this.checkApprovals(log);
      await this.run(log);
    } catch (err) {
      log.push(`run failed: ${String(err)}`);
      console.error(JSON.stringify({ msg: "intake run failed", error: String(err) }));
    }
    await this.ctx.storage.put("lastRun", { at: new Date(started).toISOString(), ms: Date.now() - started, log: log.slice(-40) });
  }

  /** A reaction went through the gateway: promote if it's an approval on a card. */
  async onReaction(spaceId: string, messageId: string, emoji: string): Promise<void> {
    if (!APPROVE.has(emoji)) return;
    const row = this.ctx.storage.sql.exec("SELECT id FROM items WHERE message_id = ? AND status = 'posted'", messageId).toArray()[0];
    if (!row) return;
    const { message } = (await this.harbor("GET", `/v1/spaces/${spaceId}/messages/${messageId}`)) as { message: Msg };
    if (await this.approvedByPerson(message)) await this.promote(String(row.id), []);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const keyOk = !!this.env.HARBOR_INTERNAL_KEY && url.searchParams.get("key") === this.env.HARBOR_INTERNAL_KEY;
    const page = (title: string, body: string, status = 200) =>
      new Response(
        `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:640px;margin:24px auto;padding:0 16px"><h2>${title}</h2>${body}</body>`,
        { status, headers: { "content-type": "text/html; charset=utf-8" } },
      );

    if (url.pathname === "/_intake/x/callback") return this.xCallback(url, page);
    if (!keyOk) return new Response("Not found", { status: 404 });

    if (url.pathname === "/_intake/status") {
      const counts = this.ctx.storage.sql.exec("SELECT status, COUNT(*) AS n FROM items GROUP BY status").toArray();
      return Response.json({
        configured: {
          agentKey: !!this.env.AGENT_KEY, gemini: !!this.env.GEMINI_API_KEY, github: !!this.env.INTAKE_GH_TOKEN,
          x: !!(await this.ctx.storage.get("x")), xClientId: !!this.env.X_CLIENT_ID,
          youtubePlaylists: list(this.env.YT_PLAYLISTS).length, youtubeChannels: list(this.env.YT_CHANNELS).length,
          googleDoc: !!(this.env.GOOGLE_SA_JSON && this.env.NOTEBOOK_DOC_ID),
        },
        counts: Object.fromEntries(counts.map((r) => [r.status, r.n])),
        lastRun: (await this.ctx.storage.get("lastRun")) ?? null,
      });
    }
    if (url.pathname === "/_intake/run") {
      await this.schedule();
      return page("Intake started", "<p>It's running. The digest shows up in Rowboat in a few minutes.</p>");
    }
    if (url.pathname === "/_intake/x/login") return this.xLogin(page);
    return new Response("Not found", { status: 404 });
  }

  // ── the run ────────────────────────────────────────────────────────────────

  private async run(log: string[]): Promise<void> {
    if (!this.env.AGENT_KEY || !this.env.AGENT_ORG) return void log.push("skipped: AGENT_KEY / AGENT_ORG not set");
    if (!this.env.GEMINI_API_KEY) return void log.push("skipped: GEMINI_API_KEY not set");

    const candidates: Candidate[] = [];
    const add = (c: Candidate) => {
      if (candidates.some((x) => x.id === c.id)) return;
      if (this.ctx.storage.sql.exec("SELECT 1 FROM items WHERE id = ?", c.id).toArray().length) return;
      candidates.push(c);
    };
    for (const [name, collect] of [
      ["youtube", () => this.collectYouTube(add, log)],
      ["x", () => this.collectX(add, log)],
      ["inbox", () => this.collectInbox(add, log)],
    ] as const) {
      try {
        await collect();
      } catch (err) {
        log.push(`${name} failed: ${String(err).slice(0, 300)}`);
      }
    }
    log.push(`candidates: ${candidates.length}`);
    if (!candidates.length) return;

    const context = await this.teamContext();
    const batch = candidates.slice(0, MAX_ITEMS_PER_RUN);
    const done: { c: Candidate; card: Card }[] = [];
    for (const c of batch) {
      try {
        done.push({ c, card: await this.analyze(c, context) });
      } catch (err) {
        log.push(`analyze ${c.id} failed: ${String(err).slice(0, 200)}`);
        continue; // retried next run (not marked seen)
      }
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO items (id, source, url, title, author, created_at, status, priority, card) VALUES (?,?,?,?,?,?,?,?,?)",
        c.id, c.source, c.url, c.title, c.author, Date.now(), "analyzed", done.at(-1)!.card.priority, JSON.stringify(done.at(-1)!.card),
      );
      await sleep(3_000); // stay well inside Gemini's free-tier rate limit
    }
    if (candidates.length > batch.length) log.push(`${candidates.length - batch.length} more wait for the next run`);
    if (!done.length) return;
    done.sort((a, b) => PRI_ORDER[a.card.priority] - PRI_ORDER[b.card.priority]);

    await this.deliverRowboat(done, log);
    await this.deliverRepo(done, log).catch((err) => log.push(`repo delivery failed: ${String(err).slice(0, 200)}`));
    await this.deliverDoc(done, log).catch((err) => log.push(`doc delivery failed: ${String(err).slice(0, 200)}`));
  }

  // ── collectors ─────────────────────────────────────────────────────────────

  private async collectYouTube(add: (c: Candidate) => void, log: string[]): Promise<void> {
    const feeds: { url: string; curated: boolean }[] = [];
    for (const p of list(this.env.YT_PLAYLISTS)) {
      const id = p.match(/[?&]list=([\w-]+)/)?.[1] ?? p;
      feeds.push({ url: `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(id)}`, curated: true });
    }
    for (const ch of list(this.env.YT_CHANNELS)) {
      const id = ch.startsWith("UC") ? ch : await this.resolveChannel(ch);
      if (!id) {
        log.push(`youtube: couldn't resolve channel ${ch}`);
        continue;
      }
      feeds.push({ url: `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, curated: false });
    }
    // Channels: only what's new since we started watching (a first run doesn't backfill years of uploads).
    const since = Date.now() - 3 * 86_400_000;
    for (const feed of feeds) {
      const res = await fetch(feed.url);
      if (!res.ok) {
        log.push(`youtube feed ${res.status}: ${feed.url}`);
        continue;
      }
      for (const v of parseFeed(await res.text())) {
        if (!feed.curated && Date.parse(v.published) < since) continue;
        add({ id: `yt:${v.videoId}`, source: "youtube", url: `https://www.youtube.com/watch?v=${v.videoId}`, title: v.title, author: v.author, text: v.description });
      }
    }
  }

  private async resolveChannel(handleOrUrl: string): Promise<string | null> {
    const cacheKey = `yt-channel:${handleOrUrl}`;
    const cached = await this.ctx.storage.get<string>(cacheKey);
    if (cached) return cached;
    const url = handleOrUrl.startsWith("http") ? handleOrUrl : `https://www.youtube.com/${handleOrUrl.startsWith("@") ? handleOrUrl : "@" + handleOrUrl}`;
    const html = await (await fetch(url, { headers: { "accept-language": "en" } })).text();
    const id = html.match(/"(?:channelId|externalId)":"(UC[\w-]{22})"/)?.[1] ?? null;
    if (id) await this.ctx.storage.put(cacheKey, id);
    return id;
  }

  private async collectX(add: (c: Candidate) => void, log: string[]): Promise<void> {
    const auth = await this.xToken();
    if (!auth) return;
    const q = "max_results=50&tweet.fields=created_at,author_id,note_tweet,entities&expansions=author_id&user.fields=username,name";
    const res = await fetch(`https://api.x.com/2/users/${auth.userId}/bookmarks?${q}`, { headers: { authorization: `Bearer ${auth.access}` } });
    const json = (await res.json()) as {
      data?: { id: string; text: string; author_id: string; note_tweet?: { text: string }; entities?: { urls?: { expanded_url: string }[] } }[];
      includes?: { users?: { id: string; username: string; name: string }[] };
      title?: string;
      detail?: string;
    };
    if (!res.ok) return void log.push(`x bookmarks ${res.status}: ${json.detail ?? json.title ?? ""}`);
    const users = new Map((json.includes?.users ?? []).map((u) => [u.id, u]));
    for (const t of json.data ?? []) {
      const u = users.get(t.author_id);
      const links = (t.entities?.urls ?? []).map((l) => l.expanded_url).filter((l) => !/(?:x|twitter)\.com\/.+\/(?:photo|video)\//.test(l));
      const handle = u ? `@${u.username}` : "someone";
      add({
        id: `x:${t.id}`, source: "x", url: `https://x.com/${u?.username ?? "i"}/status/${t.id}`,
        title: `${handle}: ${(t.note_tweet?.text ?? t.text).slice(0, 80)}`, author: u ? `${u.name} (${handle})` : handle,
        text: t.note_tweet?.text ?? t.text, ...(links.length ? { note: `Links in the post: ${links.join(" ")}` } : {}),
      });
    }
  }

  private async collectInbox(add: (c: Candidate) => void, log: string[]): Promise<void> {
    const name = (this.env.INBOX_SPACE || "inbox").toLowerCase();
    const { spaces } = (await this.harbor("GET", "/v1/spaces")) as { spaces: { id: string; name: string; kind: string }[] };
    const inbox = spaces.find((s) => s.kind !== "direct" && s.name.toLowerCase().replace(/^#/, "") === name);
    if (!inbox) return;
    const me = await this.me();
    const cursorKey = `inbox-cursor:${inbox.id}`;
    const after = (await this.ctx.storage.get<number>(cursorKey)) ?? 0;
    const { messages } = (await this.harbor("GET", `/v1/spaces/${inbox.id}/stream?afterOffset=${after}&limit=100`)) as { messages: Msg[] };
    let max = after;
    for (const m of messages) {
      max = Math.max(max, m.offset);
      if (m.author.memberId === me || !m.body) continue;
      const note = m.body.replace(/https?:\/\/\S+/g, "").replace(/\[@([^\]]+)\]\(#member:[^)]+\)/g, "@$1").trim();
      for (const raw of m.body.match(/https?:\/\/[^\s)>\]]+/g) ?? []) {
        const link = raw.replace(/[.,;!?]+$/, "");
        const yt = youtubeId(link);
        const tw = tweetId(link);
        if (yt) add({ id: `yt:${yt}`, source: "youtube", url: `https://www.youtube.com/watch?v=${yt}`, title: "YouTube video", author: "", text: "", ...(note ? { note } : {}) });
        else if (tw) {
          const embed = await this.xEmbed(link);
          add({ id: `x:${tw}`, source: "x", url: link, title: embed?.title ?? "Post on X", author: embed?.author ?? "", text: embed?.text ?? "", ...(note ? { note } : {}) });
        } else {
          const page = await this.webText(link);
          add({ id: `url:${link.replace(/[#?].*$/, "")}`, source: "web", url: link, title: page.title || link, author: new URL(link).hostname, text: page.text, ...(note ? { note } : {}) });
        }
      }
    }
    if (max > after) await this.ctx.storage.put(cursorKey, max);
    log.push(`inbox: read ${messages.length} message(s)`);
  }

  /** Public post text without the paid API (X's oEmbed). */
  private async xEmbed(link: string): Promise<{ title: string; author: string; text: string } | null> {
    const res = await fetch(`https://publish.twitter.com/oembed?omit_script=1&url=${encodeURIComponent(link)}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { author_name?: string; html?: string };
    const text = esc((j.html ?? "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")).replace(/\s*—\s*[^—]*$/, "").trim();
    return { title: `${j.author_name ?? "X"}: ${text.slice(0, 80)}`, author: j.author_name ?? "", text };
  }

  private async webText(link: string): Promise<{ title: string; text: string }> {
    try {
      const res = await fetch(link, { headers: { "user-agent": "Mozilla/5.0 (harbor-intake)" }, redirect: "follow" });
      const html = (await res.text()).slice(0, 400_000);
      const title = esc(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "");
      const text = esc(
        html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
      ).slice(0, 20_000);
      return { title, text };
    } catch {
      return { title: "", text: "" };
    }
  }

  // ── analysis ───────────────────────────────────────────────────────────────

  private async teamContext(): Promise<string> {
    if (!this.env.INTAKE_GH_TOKEN) return DEFAULT_CONTEXT;
    try {
      const file = (await this.gh("GET", `/repos/${this.repo()}/contents/knowledge/context.md`)) as { content: string };
      return fromB64(file.content).slice(0, 8_000);
    } catch {
      return DEFAULT_CONTEXT;
    }
  }

  private async analyze(c: Candidate, context: string): Promise<Card> {
    const prompt = [
      "Extract what is useful for this team from the item below, as one card.",
      "- summary: 2-3 sentences on what it actually says or shows.",
      "- insights: up to 5 concrete, reusable takeaways (techniques, tools, numbers, prompts, architectures).",
      "- relevance: one or two sentences on why it matters for THIS team's MVP or NEXUS Prime; be honest if it doesn't.",
      "- proposal_*: the single best thing to do with it — a feature, a script/automation, or research. Make the description specific enough for a coding agent to start, and give 2-5 testable acceptance criteria. Use proposal_kind 'none' if there's nothing worth building.",
      "- priority: P0 = unblocks the current MVP sprint, P1 = valuable soon, P2 = someday, skip = not relevant or low quality.",
      "- owner: Engine (backend, agents, infra), UI (canvas, mobile UX), or Both.",
      "",
      `TEAM CONTEXT:\n${context}`,
      "",
      `ITEM (${c.source}): ${c.title}`,
      c.author && `Author: ${c.author}`,
      `URL: ${c.url}`,
      c.note && `Note from the person who saved it: ${c.note}`,
      c.text && `Content:\n${c.text.slice(0, 15_000)}`,
    ].filter(Boolean).join("\n");

    const parts: unknown[] = [{ text: prompt }];
    if (c.source === "youtube") parts.push({ file_data: { file_uri: c.url } });
    try {
      return await this.gemini(parts);
    } catch (err) {
      if (c.source !== "youtube") throw err;
      // Private, too long, or over the daily video allowance: judge it on its title and description.
      return this.gemini([{ text: prompt + "\n\n(The video itself couldn't be watched; work from the title and description, and say so in the summary.)" }]);
    }
  }

  private async gemini(parts: unknown[], attempt = 0): Promise<Card> {
    const model = this.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { responseMimeType: "application/json", responseSchema: CARD_SCHEMA, maxOutputTokens: 2048, temperature: 0.4 },
      }),
    });
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
    if (res.status === 429 && attempt < 2) {
      await sleep(30_000);
      return this.gemini(parts, attempt + 1);
    }
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${json.error?.message ?? "failed"}`);
    const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    const card = JSON.parse(text) as Card;
    card.insights = (card.insights ?? []).slice(0, 5);
    card.acceptance_criteria = (card.acceptance_criteria ?? []).slice(0, 6);
    return card;
  }

  // ── delivery ───────────────────────────────────────────────────────────────

  private async deliverRowboat(done: { c: Candidate; card: Card }[], log: string[]): Promise<void> {
    const spaceId = await this.digestSpace();
    const keep = done.filter((d) => d.card.priority !== "skip");
    const skipped = done.filter((d) => d.card.priority === "skip");
    const date = new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Chicago" });
    const head = [
      `📥 **Daily intake — ${date}**: ${keep.length} item${keep.length === 1 ? "" : "s"} worth a look${skipped.length ? `, ${skipped.length} skipped` : ""}.`,
      keep.length ? "Open this thread and react ✅ on any card to turn it into a GitHub issue for Claude Code." : "",
      skipped.length ? `\nSkipped: ${skipped.map((d) => `[${cell(d.c.title).slice(0, 60)}](${d.c.url})`).join(" · ")}` : "",
    ].filter(Boolean).join("\n");
    const root = ((await this.harbor("POST", `/v1/spaces/${spaceId}/messages`, {
      body: head,
      ...(keep.length ? { summary: `Daily intake: ${keep.length} new item(s) — react ✅ to build` } : {}),
      actingMode: "direct",
    })) as { message: { id: string } }).message;

    for (const { c, card } of skipped) this.ctx.storage.sql.exec("UPDATE items SET status = 'skipped' WHERE id = ?", c.id);
    for (const { c, card } of keep) {
      const body = [
        `**${card.priority} · ${card.owner}** — **${card.proposal_kind === "none" ? card.title : card.proposal_title}**`,
        `${ICON[c.source]} [${cell(c.title).slice(0, 90)}](${c.url})${c.author ? ` · ${cell(c.author)}` : ""}`,
        "",
        card.summary,
        card.insights.length ? "\n" + card.insights.map((i) => `- ${i}`).join("\n") : "",
        `\n**Why it matters:** ${card.relevance}`,
        card.proposal_kind !== "none" ? `\n**Proposed ${card.proposal_kind}:** ${card.proposal_description}` : "",
        card.proposal_kind !== "none" ? "\n✅ react to build this" : "",
      ].filter(Boolean).join("\n");
      const msg = ((await this.harbor("POST", `/v1/spaces/${spaceId}/messages`, {
        threadRoot: root.id, body, actingMode: "direct",
      })) as { message: { id: string } }).message;
      this.ctx.storage.sql.exec(
        "UPDATE items SET status = ?, space_id = ?, message_id = ?, root_id = ? WHERE id = ?",
        card.proposal_kind === "none" ? "noted" : "posted", spaceId, msg.id, root.id, c.id,
      );
    }
    log.push(`rowboat: posted ${keep.length} card(s)`);
  }

  private async deliverRepo(done: { c: Candidate; card: Card }[], log: string[]): Promise<void> {
    if (!this.env.INTAKE_GH_TOKEN) return;
    const day = localDay();
    const path = `knowledge/inbox/${day}-intake.md`;
    const md = [
      `Source: harbor-edge daily intake, ${day}`,
      "",
      ...done.map(({ c, card }) => [
        `## ${card.priority} — ${card.title}`,
        `${c.source} · [${cell(c.title)}](${c.url})${c.author ? ` · ${cell(c.author)}` : ""}`,
        "",
        card.summary,
        "",
        ...card.insights.map((i) => `- ${i}`),
        "",
        `**Why it matters:** ${card.relevance}`,
        card.proposal_kind !== "none" ? `\n**Proposed ${card.proposal_kind}: ${card.proposal_title}**\n\n${card.proposal_description}\n\n${card.acceptance_criteria.map((a) => `- [ ] ${a}`).join("\n")}` : "",
        "",
      ].join("\n")),
    ].join("\n");
    await this.putFile(path, (prev) => (prev ? prev + "\n" + md.split("\n").slice(2).join("\n") : md), `Intake ${day}: ${done.length} item(s)`);

    const rows = done
      .filter((d) => d.card.priority !== "skip")
      .map(({ c, card }) => `| | ${cell(card.title)} | [${path.split("/").pop()}](inbox/${path.split("/").pop()}) | ${cell(card.relevance)} | ${cell(card.proposal_kind === "none" ? "—" : card.proposal_title)} | ${card.priority} | ${card.owner} |`);
    if (rows.length) {
      await this.putFile("knowledge/digest.md", (prev) => {
        const base = (prev ?? "# Knowledge digest\n\n| Pick | Insight | Source file | Why it matters for the MVP | Proposed sprint item | Pri | Owner |\n|---|---|---|---|---|---|---|\n").replace(/\n\| \| \| \| \| \| \| \|\n?$/, "\n");
        return base.replace(/\n*$/, "\n") + rows.join("\n") + "\n";
      }, `Digest: ${rows.length} new row(s)`);
    }
    log.push(`repo: wrote ${path}`);
  }

  private async deliverDoc(done: { c: Candidate; card: Card }[], log: string[]): Promise<void> {
    if (!this.env.GOOGLE_SA_JSON || !this.env.NOTEBOOK_DOC_ID) return;
    const day = localDay();
    const text =
      `\n\n===== Intake ${day} =====\n` +
      done.map(({ c, card }) =>
        `\n[${card.priority}] ${card.title}\nSource: ${c.url}${c.author ? ` (${c.author})` : ""}\n${card.summary}\n${card.insights.map((i) => `• ${i}`).join("\n")}\nWhy it matters: ${card.relevance}\n${card.proposal_kind !== "none" ? `Proposed ${card.proposal_kind}: ${card.proposal_title} — ${card.proposal_description}\n` : ""}`,
      ).join("");
    const token = await this.googleToken();
    const res = await fetch(`https://docs.googleapis.com/v1/documents/${this.env.NOTEBOOK_DOC_ID}:batchUpdate`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ requests: [{ insertText: { endOfSegmentLocation: {}, text } }] }),
    });
    if (!res.ok) throw new Error(`Docs ${res.status}: ${(await res.text()).slice(0, 200)}`);
    log.push("google doc: appended");
  }

  // ── approvals → GitHub issues ──────────────────────────────────────────────

  private async checkApprovals(log: string[]): Promise<void> {
    if (!this.env.AGENT_KEY || !this.env.AGENT_ORG || !this.env.INTAKE_GH_TOKEN) return;
    const cutoff = Date.now() - 21 * 86_400_000;
    const rows = this.ctx.storage.sql.exec(
      "SELECT DISTINCT space_id, root_id FROM items WHERE status = 'posted' AND created_at > ? AND root_id IS NOT NULL", cutoff,
    ).toArray();
    for (const r of rows) {
      const thread = (await this.harbor("GET", `/v1/spaces/${r.space_id}/threads/${r.root_id}?limit=200`)) as { messages: Msg[] };
      for (const m of thread.messages) {
        const item = this.ctx.storage.sql.exec("SELECT id FROM items WHERE message_id = ? AND status = 'posted'", m.id).toArray()[0];
        if (item && (await this.approvedByPerson(m))) await this.promote(String(item.id), log);
      }
    }
  }

  private async approvedByPerson(m: Msg): Promise<boolean> {
    const me = await this.me();
    return (m.reactions ?? []).some((r) => APPROVE.has(r.emoji) && r.memberIds.some((id) => id !== me));
  }

  private async promote(itemId: string, log: string[]): Promise<void> {
    if (this.promoting.has(itemId) || !this.env.INTAKE_GH_TOKEN) return;
    this.promoting.add(itemId);
    try {
      const row = this.ctx.storage.sql.exec("SELECT * FROM items WHERE id = ? AND status = 'posted'", itemId).toArray()[0];
      if (!row) return;
      const card = JSON.parse(String(row.card)) as Card;
      const body = [
        `**${card.proposal_kind[0]!.toUpperCase() + card.proposal_kind.slice(1)}** · ${card.priority} · owner: ${card.owner}`,
        "",
        card.proposal_description,
        "",
        "### Acceptance criteria",
        ...card.acceptance_criteria.map((a) => `- [ ] ${a}`),
        "",
        "### Source",
        `${row.source}: [${cell(String(row.title))}](${row.url})${row.author ? ` · ${cell(String(row.author))}` : ""}`,
        "",
        card.summary,
        "",
        ...card.insights.map((i) => `- ${i}`),
        "",
        "---",
        "@claude please implement this. Read AGENTS.md first: the owner works only from a phone, keep the change small, and open a PR with a one-line \"how to verify from the phone\" note.",
      ].join("\n");
      const labels = ["intake", card.priority.toLowerCase(), card.owner.toLowerCase()];
      const issue = (await this.gh("POST", `/repos/${this.repo()}/issues`, { title: card.proposal_title, body, labels }).catch((err) => {
        if (!String(err).includes("422")) throw err;
        return this.gh("POST", `/repos/${this.repo()}/issues`, { title: card.proposal_title, body }); // labels refused: file it bare
      })) as { number: number; html_url: string };
      this.ctx.storage.sql.exec("UPDATE items SET status = 'promoted', issue = ? WHERE id = ?", issue.number, itemId);
      await this.harbor("POST", `/v1/spaces/${row.space_id}/messages`, {
        threadRoot: row.root_id,
        body: `📌 **${cell(card.proposal_title)}** → [issue #${issue.number}](${issue.html_url}). Claude Code will open a PR there for you to review.`,
        actingMode: "direct",
      }).catch(() => {});
      log.push(`promoted ${itemId} → #${issue.number}`);
    } finally {
      this.promoting.delete(itemId);
    }
  }

  // ── X OAuth 2.0 (PKCE, your own account's bookmarks) ───────────────────────

  private xRedirect(): string {
    return `https://${this.env.APEX_DOMAIN}/_intake/x/callback`;
  }

  private async xLogin(page: (t: string, b: string, s?: number) => Response): Promise<Response> {
    if (!this.env.X_CLIENT_ID) return page("X isn't set up yet", "<p>Add X_CLIENT_ID to harbor.config.env and redeploy first.</p>", 400);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
    const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    await this.ctx.storage.put("x-pending", { state, verifier, at: Date.now() });
    const q = new URLSearchParams({
      response_type: "code", client_id: this.env.X_CLIENT_ID, redirect_uri: this.xRedirect(), scope: X_SCOPES,
      state, code_challenge: challenge, code_challenge_method: "S256",
    });
    return Response.redirect(`https://x.com/i/oauth2/authorize?${q}`, 302);
  }

  private async xCallback(url: URL, page: (t: string, b: string, s?: number) => Response): Promise<Response> {
    const pending = await this.ctx.storage.get<{ state: string; verifier: string; at: number }>("x-pending");
    const code = url.searchParams.get("code");
    if (!pending || !code || url.searchParams.get("state") !== pending.state || Date.now() - pending.at > 15 * 60_000) {
      return page("That link expired", "<p>Open the connect link again and approve within 15 minutes.</p>", 400);
    }
    await this.ctx.storage.delete("x-pending");
    try {
      const tok = await this.xTokenRequest({ grant_type: "authorization_code", code, redirect_uri: this.xRedirect(), code_verifier: pending.verifier });
      const me = (await (await fetch("https://api.x.com/2/users/me", { headers: { authorization: `Bearer ${tok.access}` } })).json()) as { data?: { id: string; username: string } };
      if (!me.data) throw new Error("couldn't read your X account");
      await this.ctx.storage.put("x", { ...tok, userId: me.data.id, username: me.data.username });
      return page("X connected ✓", `<p>Bookmarks from <b>@${me.data.username}</b> will be in tomorrow morning's digest. You can close this tab.</p>`);
    } catch (err) {
      return page("X didn't connect", `<p>${String(err).replace(/</g, "&lt;")}</p>`, 500);
    }
  }

  private async xTokenRequest(form: Record<string, string>): Promise<{ access: string; refresh: string; expires: number }> {
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (this.env.X_CLIENT_SECRET) headers.authorization = `Basic ${btoa(`${this.env.X_CLIENT_ID}:${this.env.X_CLIENT_SECRET}`)}`;
    const res = await fetch("https://api.x.com/2/oauth2/token", {
      method: "POST", headers, body: new URLSearchParams({ ...form, client_id: this.env.X_CLIENT_ID! }),
    });
    const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
    if (!res.ok || !j.access_token) throw new Error(`X token ${res.status}: ${j.error_description ?? j.error ?? "failed"}`);
    return { access: j.access_token, refresh: j.refresh_token ?? form.refresh_token ?? "", expires: Date.now() + (j.expires_in ?? 7200) * 1000 };
  }

  private async xToken(): Promise<{ access: string; userId: string } | null> {
    const saved = await this.ctx.storage.get<{ access: string; refresh: string; expires: number; userId: string; username: string }>("x");
    if (!saved || !this.env.X_CLIENT_ID) return null;
    if (saved.expires - Date.now() > 120_000) return saved;
    const fresh = await this.xTokenRequest({ grant_type: "refresh_token", refresh_token: saved.refresh }); // refresh tokens rotate
    await this.ctx.storage.put("x", { ...saved, ...fresh });
    return { access: fresh.access, userId: saved.userId };
  }

  // ── Google service account → Docs API ──────────────────────────────────────

  private async googleToken(): Promise<string> {
    const cached = await this.ctx.storage.get<{ token: string; exp: number }>("google-token");
    if (cached && cached.exp - Date.now() > 60_000) return cached.token;
    const sa = JSON.parse(this.env.GOOGLE_SA_JSON!) as { client_email: string; private_key: string };
    const now = Math.floor(Date.now() / 1000);
    const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
      iss: sa.client_email, scope: "https://www.googleapis.com/auth/documents",
      aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    })}`;
    const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
    const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!j.access_token) throw new Error(`Google token: ${j.error_description ?? res.status}`);
    await this.ctx.storage.put("google-token", { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }

  // ── Harbor / GitHub plumbing ───────────────────────────────────────────────

  private meId: string | null = null;
  private async me(): Promise<string> {
    if (!this.meId) this.meId = ((await this.harbor("GET", "/v1/me")) as { member: { id: string } }).member.id;
    return this.meId;
  }

  private async digestSpace(): Promise<string> {
    const { spaces } = (await this.harbor("GET", "/v1/spaces")) as { spaces: { id: string; name: string; kind: string; isDefault?: boolean; archived?: boolean }[] };
    const shared = spaces.filter((s) => s.kind !== "direct" && !s.archived);
    const wanted = (this.env.DIGEST_SPACE || "").toLowerCase();
    const pick = (wanted && shared.find((s) => s.name.toLowerCase() === wanted)) || shared.find((s) => s.isDefault) || shared[0];
    if (!pick) throw new Error("the agent isn't in any space");
    return pick.id;
  }

  private async harbor(method: string, path: string, body?: unknown): Promise<unknown> {
    const host = `${this.env.AGENT_ORG}.${this.env.APEX_DOMAIN}`;
    const res = await getContainer(this.env.HARBOR, INSTANCE).fetch(
      new Request(`https://${host}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.env.AGENT_KEY}`, "content-type": "application/json", "x-forwarded-host": host, "x-forwarded-proto": "https" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`Harbor ${method} ${path} → ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  private repo(): string {
    return this.env.INTAKE_GH_REPO || "connordmcneely96/harbor-edge";
  }

  private async gh(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.env.INTAKE_GH_TOKEN}`, accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28", "user-agent": "harbor-edge-intake",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`GitHub ${method} ${path} → ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  private async putFile(path: string, update: (prev: string | null) => string, message: string): Promise<void> {
    let prev: string | null = null;
    let sha: string | undefined;
    try {
      const f = (await this.gh("GET", `/repos/${this.repo()}/contents/${path}`)) as { content: string; sha: string };
      prev = fromB64(f.content);
      sha = f.sha;
    } catch (err) {
      if (!String(err).includes("404")) throw err;
    }
    await this.gh("PUT", `/repos/${this.repo()}/contents/${path}`, { message, content: b64(update(prev)), ...(sha ? { sha } : {}) });
  }
}
