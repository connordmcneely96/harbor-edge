/**
 * Harbor edge gateway: a reverse proxy Worker in front of the Harbor container.
 *
 *   /v1/live   WebSocket upgrade → container (101 + socket passed through untouched)
 *   /mcp       MCP streamable HTTP (POST + SSE) → container, streamed, never buffered
 *   /mcp/k/<agent key>  640C: the same, for MCP clients with no header field (src/door.ts)
 *   /*         everything else (REST /v1/*, apex org admin, OAuth consent) → container
 *   /_edge/*   answered by the Worker itself (health, version, Hyperdrive probe)
 *   /_github/hook  GitHub webhook (HMAC-verified) → intake posts PR/check status to the card's thread
 *   /audio-decisions  audio + questions (multipart, Bearer HARBOR_INTERNAL_KEY) → Hume Audio Decisions (src/agent.ts)
 *   /_templates    GET, apex only: AI template library metadata (static JSON, answered by the Worker)
 *   /api/bots[/:id]  apex only: wrong HTTP method → 405 + Allow (src/http-method-validation.ts); else → container
 *   /api/grokbot/templates  GET, apex only, Bearer HARBOR_INTERNAL_KEY: Grok Bot template registry (answered by the Worker)
 *   /onboarding/grok  GET, apex only: Grok Bot Class onboarding page (static HTML, src/grok-onboarding.ts)
 *   /open-webui    GET, apex only: redirect to Open WebUI at OPEN_WEBUI_URL, else 503 setup info (src/open-webui.ts)
 *   ORBIT_HOST / OPEN_WEBUI_HOST  whole host → the Orbit / Open WebUI container (src/apps.ts, 639F/G)
 *
 * Harbor picks the org from the hostname (<slug>.<APEX_DOMAIN>). The container
 * sees the request arrive on localhost, so the Worker stamps X-Forwarded-Host
 * and X-Forwarded-Proto. Harbor trusts both (deployment.ts, origin.ts, ws.ts),
 * so org resolution and self-described URLs (MCP and OAuth metadata) stay correct.
 */
import { DAILY_RECORDINGS, LINES as VOICE_LINES, WHISPER_MODEL, dayOf, heard, sizeCheck, toBase64 } from "./voice-text";
import { readNotes } from "./fix";
import { put as phonePut } from "./phone-outbox";
import { focusOk, readQuiet } from "./later";
import { readSub } from "./push";
import { Container, getContainer } from "@cloudflare/containers";
import { Client } from "pg";
import { AgentBrain, audioDecisions, ownAppNotSetUp, withAppServers } from "./agent";
import { IntakeBrain } from "./intake";
import { validateMethod } from "./http-method-validation";
import { GROK_BOT_TEMPLATES } from "./grok-bot-templates";
import { grokOnboardingRoute } from "./grok-onboarding";
import { openWebUIRoute } from "./open-webui";
import { appFor, appLinks, appRoute, openWebUIAppUrl, OpenWebUIContainer, OrbitContainer, type AppsEnv } from "./apps";
import { versionRoute } from "./_edge/version";
import { anyWake, mcpPostSpace, type WakeInvocation, type MailBinding } from "./wake";
import { DOOR_PREFIX, doorKey, doorProbeResponse, doorReplies, doorRequest, doorResponse, finishAnswered, isDoorDiscovery } from "./door";
import { agentOf, intakeOf } from "./tenant";
import { buildCatalog } from "./catalog";
import { MAX_WATCH_BODY, readCapped } from "./seat-rights";
import { mcpServers, tokenVar } from "./mcp";
import { mailHook } from "./mail-gate";
import { card as loadoutCard, factsFrom, screen as loadoutScreen } from "./loadout";
import { route as modelRoute, ROUTER_VERSION, type Task } from "./models";
import { SKILLS } from "./skills-data";

export { AgentBrain, IntakeBrain, OrbitContainer, OpenWebUIContainer };
export { ContainerProxy } from "@cloudflare/containers"; // carries Open WebUI's model calls to src/app-models.ts

/** Must match the weekly entry in wrangler.toml [triggers]. */
const WEEKLY_CRON = "0 1 * * 1";
const WATCH_CRON = "*/30 * * * *";
const ROOM_CRON = "*/5 * * * *";

export interface Env {
  HARBOR: DurableObjectNamespace<HarborContainer>;
  DATABASE: Hyperdrive;
  AI: Ai;
  AGENT_BRAIN: DurableObjectNamespace<AgentBrain>;
  INTAKE: DurableObjectNamespace<IntakeBrain>;
  /** This deploy's version id and time (wrangler.toml [version_metadata]); "status" compares main against it. */
  CF_VERSION_METADATA?: WorkerVersionMetadata;

  // vars
  PORT: string;
  AUTH_PUBLISHABLE_KEY: string;
  APEX_DOMAIN: string;
  AUTH_ISSUER: string;
  DATABASE_POOL_MAX?: string;
  HARBOR_WEB_ORIGINS?: string;
  HARBOR_WEB_APP_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_PROTECTED_PATHS?: string;
  ACCESS_PROTECT_APEX?: string;

  // secrets
  DATABASE_URL: string;
  HARBOR_INTERNAL_KEY?: string;
  HARBOR_INTEGRATION_KEY?: string;
  BLOBS_S3_BUCKET?: string;
  BLOBS_S3_ENDPOINT?: string;
  BLOBS_S3_ACCESS_KEY_ID?: string;
  BLOBS_S3_SECRET_ACCESS_KEY?: string;

  // the group's agent (src/agent.ts); off unless AGENT_KEY and AGENT_ORG are set
  AGENT_KEY?: string;
  AGENT_ORG?: string;
  // 640B: Claude's seat in the engine hub (src/hub.ts); off unless HUB_AGENT_KEY_CLAUDE is set (also needs INTAKE_GH_TOKEN)
  HUB_AGENT_KEY_CLAUDE?: string;
  // Wake on mention (src/wake.ts): Grok Bot's webhook routine. Off unless both are set.
  GROK_WAKE_URL?: string;
  GROK_WAKE_KEY?: string;
  // The same for Gemini: an email to the inbox its task watches. Off unless GEMINI_WAKE_EMAIL is set.
  GEMINI_WAKE_EMAIL?: string;
  // Antigravity on a mention, through the Gemini API (src/antigravity.ts). Off unless both keys are set; the rest have defaults.
  ANTIGRAVITY_API_KEY?: string;
  ANTIGRAVITY_SEAT_KEY?: string;
  ANTIGRAVITY_AGENT?: string;
  ANTIGRAVITY_DAILY_RUNS?: string;
  ANTIGRAVITY_MAX_TOKENS?: string;
  WAKE_FROM?: string;
  WAKE_MAIL?: MailBinding;
  /** 640B: the repo a hub build goes to by default (must be in BUILD_REPOS or be INTAKE_GH_REPO). */
  HUB_CLAUDE_REPO?: string;
  /** The private repo whose one issue mirrors #team for Claude's project chats (src/room.ts). */
  ROOM_GH_REPO?: string;
  /** 640U: repos whose builder reads the billing label, so an admin may pick API key there (comma-separated). */
  HUB_CLAUDE_API_BILLING?: string;
  /** 305: Rowboat member IDs that may merge from the app. IDs only. Empty = nobody. */
  MERGE_MEMBERS?: string;
  AGENT_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;

  // knowledge intake (src/intake.ts); needs AGENT_KEY + GEMINI_API_KEY
  YT_PLAYLISTS?: string;
  YT_CHANNELS?: string;
  INBOX_SPACE?: string;
  DIGEST_SPACE?: string;
  INTAKE_GH_REPO?: string;
  INTAKE_GH_TOKEN?: string;
  KNOWLEDGE_GH_REPO?: string;
  ENGINE_BUILDER?: string;
  UI_BUILDER?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  NOTEBOOK_DOC_ID?: string;
  GOOGLE_SA_JSON?: string;

  // H1 loop (630T/V/W): GitHub status back, lane caps, who may resume
  GITHUB_WEBHOOK_SECRET?: string;
  MAX_OPEN_PER_LANE?: string;
  BUILD_REPOS?: string;
  INTAKE_DAILY_CAP?: string;
  HARBOR_ADMINS?: string;
  // Runway 25, part 2: email in. The secret makes /_mail/hook exist; senders is a comma list of addresses we know.
  MAIL_HOOK_SECRET?: string;
  MAIL_SENDERS?: string;
  MAIL_ATTACHMENT_KINDS?: string;

  // H1 step 2 (632A/632B): model routing through AI Gateway, weekly caps per agent
  AI_GATEWAY?: string;
  SCORE_MODEL?: string;
  SPRINT_MODEL?: string;
  SPEC_MODEL?: string;
  SPEC_GATE?: string;
  NOTEBOOK_BRIDGE?: string;
  NOTEBOOK_TITLE?: string;
  PRIVATE_SPACES?: string;
  // 630U: knowledge-mcp (Nexus Sprints) base URL; empty = Sprints sync off
  KNOWLEDGE_MCP_URL?: string;
  /** 639E: allowlisted MCP servers for the agents, "name=https://…,name2=https://…" (src/mcp.ts). */
  MCP_SERVERS?: string;
  /** H-NV1HH6: Orbit's MCP endpoint (src/orbit-mcp.ts). */
  ORBIT_MCP_URL?: string;
  // 634D: the Spaces web app host; the Harbor app at /harbor/ there may read /api/v1/bridge
  WEB_DOMAIN?: string;
  LANE_OWNERS?: string;
  AGENT_WEEKLY_USD?: string;
  /** "on": the planning round asks the seated agents for a plan first (runway 60). Off by default. */
  PLANNING_ASK?: string;
  CF_ACCOUNT_ID?: string;
  CF_AIG_TOKEN?: string;

  // Hume Audio Decisions (src/agent.ts audioDecisions): /audio-decisions answers 503 until set
  HUME_API_KEY?: string;
  // phone alerts (src/notify.ts, 630T): ntfy topic (free), optional Pushover keys
  NTFY_TOPIC?: string;
  NTFY_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  NTFY_SERVER?: string;
  PUSHOVER_TOKEN?: string;
  PUSHOVER_USER?: string;
  // Open WebUI (src/open-webui.ts): https address of a running instance; /open-webui answers 503 until set
  OPEN_WEBUI_URL?: string;
  // 639F/G: Orbit and Open WebUI containers (src/apps.ts). Host empty = app off.
  ORBIT_HOST?: string;
  OPEN_WEBUI_HOST?: string;
  ORBIT_APP_KEY?: string;
  ORBIT_DATABASE_URL?: string;
  OPEN_WEBUI_SECRET_KEY?: string;
  OPEN_WEBUI_DATABASE_URL?: string;
  ORBIT?: DurableObjectNamespace<OrbitContainer>;
  OPEN_WEBUI?: DurableObjectNamespace<OpenWebUIContainer>;
}

/** Harbor holds its live hub in memory, so every request goes to one instance. */
const INSTANCE = "harbor-primary";

/** Drop unset/empty values so Harbor's `process.env.X ?? default` logic still applies. */
function compact(vars: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) if (v !== undefined && v !== "") out[k] = v;
  return out;
}

export class HarborContainer extends Container<Env> {
  defaultPort = 4272;
  // Long idle window: an open /v1/live socket or MCP SSE stream keeps it awake
  // anyway; this only decides how fast an idle Harbor goes to sleep.
  sleepAfter = "6h";
  // Outbound is required: Neon, the OIDC issuer's JWKS, R2/S3, platform agents.
  enableInternet = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.defaultPort = Number(env.PORT || 4272);
    this.envVars = compact({
      HARBOR_MODE: "deployment",
      NODE_ENV: "production",
      // Holds the Node heap to the 512 MB the deployment was sized for.
      NODE_OPTIONS: "--max-old-space-size=512",
      PORT: String(this.defaultPort),
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_POOL_MAX: env.DATABASE_POOL_MAX,
      APEX_DOMAIN: env.APEX_DOMAIN,
      AUTH_ISSUER: env.AUTH_ISSUER,
      AUTH_PUBLISHABLE_KEY: env.AUTH_PUBLISHABLE_KEY,
      HARBOR_WEB_ORIGINS: env.HARBOR_WEB_ORIGINS,
      HARBOR_WEB_APP_URL: env.HARBOR_WEB_APP_URL,
      HARBOR_INTERNAL_KEY: env.HARBOR_INTERNAL_KEY,
      HARBOR_INTEGRATION_KEY: env.HARBOR_INTEGRATION_KEY,
      BLOBS_S3_BUCKET: env.BLOBS_S3_BUCKET,
      BLOBS_S3_ENDPOINT: env.BLOBS_S3_ENDPOINT,
      BLOBS_S3_REGION: env.BLOBS_S3_BUCKET ? "auto" : undefined,
      BLOBS_S3_FORCE_PATH_STYLE: env.BLOBS_S3_BUCKET ? "1" : undefined,
      BLOBS_S3_ACCESS_KEY_ID: env.BLOBS_S3_ACCESS_KEY_ID,
      BLOBS_S3_SECRET_ACCESS_KEY: env.BLOBS_S3_SECRET_ACCESS_KEY,
    });
  }

  override onStart(): void {
    console.log(JSON.stringify({ msg: "harbor container started", port: this.defaultPort }));
  }

  override onError(error: unknown): never {
    console.error(JSON.stringify({ msg: "harbor container error", error: String(error) }));
    throw error;
  }
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/_edge/health") {
      return Response.json({ ok: true, edge: true, at: new Date().toISOString() });
    }
    if (url.pathname === "/_edge/version") return versionRoute(request, env);

    const denied = await enforceAccess(request, env, url);
    if (denied) return denied;

    if (url.pathname === "/_edge/db") return dbProbe(request, env);

    watchSeat(request, env, ctx, url); // 107: watch only; never changes the call or the answer

    // 640C: the agent-key door, for MCP clients with no header field (src/door.ts). Org host only.
    if (isDoorDiscovery(url.pathname)) return new Response("Not found", { status: 404 });
    if (url.pathname.startsWith(DOOR_PREFIX)) {
      const key = doorKey(url.pathname);
      if (!key || !env.AGENT_ORG || url.hostname !== `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return new Response("Not found", { status: 404 });
      if (request.method === "GET") return doorProbeResponse();
      // Re-enter as a plain /mcp call, so the mention kicks after a post work the same way.
      const replies = doorReplies(await request.clone().text().catch(() => ""));
      const answer = doorResponse(await worker.fetch(doorRequest(request, key), env, ctx));
      // An agent behind the door has no way to say it finished, so its answer in the thread says it (src/door.ts).
      if (answer.ok && replies.length) {
        const sent = answer.clone().text(); // the post is stored once its answer has fully arrived
        const ask = (method: string, path: string, body?: unknown) => {
          const to = new URL(path, url);
          return proxyToHarbor(new Request(to, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, to);
        };
        ctx.waitUntil(sent.then(() => finishAnswered(replies, ask)).catch(() => {}));
      }
      return answer;
    }

    // 639F/G: orbit.<apex> and chat.<apex> (when set) are their own apps in their own containers.
    const app = appFor(env, url.hostname);
    if (app) return appRoute(request, env, app);

    // 634D / 638D: the Harbor app's home screen reads its numbers here (read-only, signed-in members only).
    if (url.pathname === "/api/v1/bridge" && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return bridgeRoute(request, env, url);
    }
    // 264, 266: what an agent reads first, and its clock. An agent's own key only (header or door), never a browser.
    if (url.pathname === BRIEFING_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return briefingRoute(request, env, url);
    // 293 (649K): every sprint in the plans, and a person's approval of one. Signed-in people only; no agent key.
    if ((url.pathname === "/api/v1/sprints" || url.pathname === PROGRESS_PATH || url.pathname === APPROVE_PATH) && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return url.pathname === APPROVE_PATH ? sprintApproveRoute(request, env, url) : sprintsRoute(request, env, url);
    }
    // 24: hold to talk. A short recording in, words out. Signed-in people only; nothing is kept.
    if (url.pathname === TALK_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return talkRoute(request, env, url);
    // 255 (647Y): the tool catalog, same sign-in and same allowed origin as the bridge. Read-only.
    if (url.pathname === "/api/v1/catalog" && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return catalogRoute(request, env, url);
    }
    if ((url.pathname === PUSH_PATH || url.pathname === PULL_PATH || url.pathname === `${PULL_PATH}/merge` || url.pathname === `${PULL_PATH}/fix`) && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return url.pathname !== PUSH_PATH ? pullRoute(request, env, url) : pushRoute(request, env, url);
    }
    if ((url.pathname === AGENTS_PATH || url.pathname.startsWith(`${AGENTS_PATH}/`)) && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return agentsRoute(request, env, url);
    }
    if (url.pathname === "/api/v1/loadout" && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return loadoutRoute(request, env, url);
    if (url.pathname === LATER_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return laterRoute(request, env, url);
    }
    if (url.pathname === CATCHUP_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return catchUpRoute(request, env, url);
    if (url.pathname === IDEA_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return ideaRoute(request, env, url);
    if (url.pathname === PHONE_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) return phoneRoute(request, env, url);
    if (url.pathname === BUTTONS_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return buttonsRoute(request, env, url);
    }
    if (url.pathname === SWITCH_PATH && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      return switchRoute(request, env, url);
    }

    if (url.hostname === env.APEX_DOMAIN) {
      const notAllowed = validateMethod(url.pathname, request.method);
      if (notAllowed) return notAllowed;
    }

    if (url.pathname === "/_github/hook" && request.method === "POST" && url.hostname === env.APEX_DOMAIN) {
      return githubHook(request, env);
    }

    if (url.pathname === "/_mail/hook" && url.hostname === env.APEX_DOMAIN) return mailHook(request, env, (m) => intakeOf(env).acceptMail(m), Date.now());

    if (url.pathname === "/audio-decisions" && url.hostname === env.APEX_DOMAIN) {
      return audioDecisions(request, env);
    }
    if (url.pathname === "/_templates" && url.hostname === env.APEX_DOMAIN) return templatesRoute(request);
    if (url.pathname === "/api/grokbot/templates" && url.hostname === env.APEX_DOMAIN) return grokbotTemplatesRoute(request, env);
    if (url.pathname === "/onboarding/grok" && url.hostname === env.APEX_DOMAIN) return grokOnboardingRoute(request);
    if (url.pathname === "/open-webui" && url.hostname === env.APEX_DOMAIN) return openWebUIRoute(request, { OPEN_WEBUI_URL: env.OPEN_WEBUI_URL || openWebUIAppUrl(env) });

    if (url.pathname.startsWith("/_intake/") && url.hostname === env.APEX_DOMAIN) {
      return intakeOf(env).fetch(request);
    }

    // A ✅ on a digest card: let intake check it right away (the daily run catches any it misses).
    const reaction = url.pathname.match(/^\/v1\/spaces\/([^/]+)\/messages\/([^/]+)\/reactions$/);
    if (request.method === "POST" && reaction && env.AGENT_KEY && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      const info = (await request.clone().json().catch(() => null)) as { emoji?: string; action?: string } | null;
      const response = await proxyToHarbor(request, env, url);
      if (response.ok && info?.action === "add" && info.emoji) {
        const [, spaceId, messageId] = reaction;
        ctx.waitUntil(intakeOf(env).onReaction(spaceId!, messageId!, info.emoji).catch(() => {}));
        ctx.waitUntil(activity(request, env, url, { kind: "reaction", spaceId: spaceId!, emoji: info.emoji }));
      }
      return response;
    }

    // A tap on a card's 🔨 Build / ⏭ Skip button (a poll vote): let intake act on it right away.
    const vote = url.pathname.match(/^\/v1\/spaces\/([^/]+)\/messages\/([^/]+)\/poll\/votes$/);
    if (request.method === "POST" && vote && env.AGENT_KEY && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      const info = (await request.clone().json().catch(() => null)) as { answerId?: number; action?: string } | null;
      const response = await proxyToHarbor(request, env, url);
      if (response.ok && info?.action === "add" && Number.isInteger(info.answerId)) {
        const [, spaceId, messageId] = vote;
        ctx.waitUntil(intakeOf(env).onVote(spaceId!, messageId!, info.answerId!).catch(() => {}));
        ctx.waitUntil(activity(request, env, url, { kind: "vote", spaceId: spaceId! }));
      }
      return response;
    }

    if (request.method === "POST" && url.pathname === "/v1/orgs" && url.hostname === env.APEX_DOMAIN) {
      return proxyToHarbor(await withOrgSlug(request), env, url);
    }

    // A posted message (app/REST) or any MCP call may have @mentioned the agent:
    // nudge it after the response is on its way. Never touches the response.
    const mayMention =
      request.method === "POST" && (url.pathname === "/mcp" || /^\/v1\/spaces\/[^/]+\/messages$/.test(url.pathname));
    if (mayMention && env.AGENT_KEY && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      const posted = url.pathname !== "/mcp" ? ((await request.clone().json().catch(() => null)) as { threadRoot?: string; body?: string } | null) : null;
      const wakes = anyWake(env);
      const mcpSpace = !posted ? mcpPostSpace(await request.clone().text().catch(() => "")) : null;
      const response = await proxyToHarbor(request, env, url);
      if (response.ok) ctx.waitUntil(agentOf(env).kick().catch(() => {}));
      // 640B: the same post may have mentioned Claude, whose connector lives in IntakeBrain.
      if (response.ok && env.HUB_AGENT_KEY_CLAUDE) ctx.waitUntil(intakeOf(env).hubKick().catch(() => {}));
      // An agent mentioned here is woken in its own app (src/wake.ts). A post's answer lists who it reached; an MCP
      // answer is a stream, so intake asks Rowboat about that Space instead.
      if (response.ok && (posted || mcpSpace) && env.ROOM_GH_REPO) ctx.waitUntil(intakeOf(env).roomKick().catch(() => {}));
      if (response.ok && wakes && mcpSpace) ctx.waitUntil(intakeOf(env).wakeSpace(mcpSpace).catch(() => {}));
      if (response.ok && posted) {
        const spaceId = url.pathname.split("/")[3]!;
        const answer = (await response.clone().json().catch(() => null)) as { message?: { id?: string; author?: { memberId?: string } }; invocations?: WakeInvocation[] } | null;
        const authorId = answer?.message?.author?.memberId;
        if (wakes && answer?.invocations?.length) ctx.waitUntil(intakeOf(env).wakeFor(answer.invocations).catch(() => {}));
        // 94: an agent's answer through its Harbor seat is read for numbers without a source. Intake decides who counts as an agent.
        if (posted.threadRoot && typeof posted.body === "string" && /\d/.test(posted.body) && answer?.message?.id && authorId) ctx.waitUntil((async () => intakeOf(env).showTape({ messageId: answer.message!.id!, authorId, body: posted.body!, spaceId, threadRootId: posted.threadRoot! }))().then(() => {}).catch(() => {}));
        ctx.waitUntil(activity(request, env, url, { kind: "message", spaceId, reply: !!posted.threadRoot, ...(authorId ? { authorId } : {}) }));
      }
      return response;
    }

    return proxyToHarbor(request, env, url);
  },

  /** wrangler.toml [triggers]: the daily intake, the weekly sprint proposal (Monday 01:00 UTC) and the night watch. */
  async scheduled(event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (event.cron === WATCH_CRON) return intakeOf(env).watch();
    if (event.cron === ROOM_CRON) {
      await (async () => intakeOf(env).dueTick())().catch((err) => console.error(JSON.stringify({ msg: "later tick failed", error: String(err).slice(0, 200) }))); // 306: the room's copy never waits on it
      await (async () => intakeOf(env).nightTick())().catch((err) => console.error(JSON.stringify({ msg: "night tick failed", error: String(err).slice(0, 200) }))); // 284
      await (async () => intakeOf(env).healthTick())().catch((err) => console.error(JSON.stringify({ msg: "health tick failed", error: String(err).slice(0, 200) }))); // 40a
      return void (await intakeOf(env).roomRead());
    }
    await intakeOf(env).schedule(event.cron === WEEKLY_CRON ? "weekly" : "daily");
  },
} satisfies ExportedHandler<Env>;

/** The app's own requests are counted (40a): the status and the time, never who asked or what for. */
export default {
  ...worker,
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const at = Date.now(), done = (status: number) => {
      if (request.method === "OPTIONS" || !new URL(request.url).pathname.startsWith("/api/v1/") || !env.CF_VERSION_METADATA?.id) return;
      ctx.waitUntil((async () => intakeOf(env).tally(env.CF_VERSION_METADATA!.id, status, Date.now() - at))().catch(() => {}));
    };
    try { const r = await worker.fetch(request, env, ctx); done(r.status); return r; } catch (err) { done(500); throw err; }
  },
} satisfies ExportedHandler<Env>;

// ── Activity alerts (638H) ──────────────────────────────────────────────────
// People's messages, replies, reactions and button taps pass through this Worker on their way to Rowboat.
// After the response is sent, intake turns them into quiet phone pings (who and where, never what was said).
// Harbor's own posts go straight to the container, so they never come back here as activity.
async function activity(request: Request, env: Env, url: URL, ev: { kind: "message" | "reaction" | "vote"; spaceId: string; reply?: boolean; emoji?: string; authorId?: string }): Promise<void> {
  try {
    let authorId = ev.authorId;
    if (!authorId) {
      const me = new URL("/v1/me", url);
      const res = await proxyToHarbor(new Request(me, { headers: request.headers }), env, me);
      authorId = res.ok ? ((await res.json().catch(() => null)) as { member?: { id?: string } } | null)?.member?.id : undefined;
    }
    await intakeOf(env).onActivity({ ...ev, ...(authorId ? { authorId } : {}) });
  } catch {
    /* alerts are best-effort; the person's action already went through */
  }
}

// ── Harbor app: Bridge data (634D / 638D) ───────────────────────────────────
//
// GET https://<org>.<APEX_DOMAIN>/api/v1/bridge from the Harbor app at https://<WEB_DOMAIN>/harbor/, with the
// browser's Rowboat session cookie. The Worker asks Rowboat who the caller is (/v1/me) and answers only members.
// Read-only by construction: GET only, and the intake method it calls changes nothing.

export function bridgeCors(env: { WEB_DOMAIN?: string }, origin: string | null): Record<string, string> {
  const allowed = env.WEB_DOMAIN ? `https://${env.WEB_DOMAIN}` : "";
  return origin && allowed && origin === allowed
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true", Vary: "Origin" }
    : { Vary: "Origin" };
}

/** The caller's credentials for Rowboat's /v1/me: cookie and Origin together (or a bearer), nothing else. */
export function bridgeAuthHeaders(request: Request): Record<string, string> {
  const h: Record<string, string> = {};
  for (const k of ["cookie", "origin", "authorization"]) {
    const v = request.headers.get(k);
    if (v) h[k] = v;
  }
  return h;
}

/** The signed-in member behind a request, asked of Rowboat's /v1/me; null when signed out. */
type Member = { id?: string; displayName?: string; kind?: string; ownerId?: string; agentKind?: string };
type Say = (status: number, body: object, extra?: Record<string, string>) => Response;
async function memberOf(request: Request, env: Env, url: URL): Promise<Member | null> {
  const me = new URL("/v1/me", url);
  // Rowboat honours its session cookie only alongside an Origin it trusts (HARBOR_WEB_ORIGINS), so pass that on too.
  const who = await proxyToHarbor(new Request(me, { headers: bridgeAuthHeaders(request) }), env, me).catch(() => null);
  const member = who?.ok ? ((await who.json().catch(() => null)) as { member?: { id?: string; displayName?: string; kind?: string; ownerId?: string; agentKind?: string } } | null)?.member : undefined;
  return member?.id ? member : null;
}

const signedOut = (env: Env, cors: Record<string, string>) =>
  Response.json({ error: "signed out", signIn: env.WEB_DOMAIN ? `https://${env.WEB_DOMAIN}/` : null }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });

async function bridgeRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const cors = bridgeCors(env, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" } });
  if (request.method !== "GET") return Response.json({ error: "read-only" }, { status: 405, headers: { ...cors, Allow: "GET" } });
  const member = await memberOf(request, env, url);
  if (!member) return signedOut(env, cors);
  const [data, own] = await Promise.all([
    (async () => (await intakeOf(env).bridge()) as Record<string, unknown>)(),
    (async () => (member.id ? await intakeOf(env).laterOf(member.id) : null))().catch(() => null), // unreadable: every card shows, none is hidden
  ]);
  return Response.json({ ...data, later: own?.later ?? {}, back: own?.back ?? [], apps: appLinks(env), you: member.displayName ?? null, youId: member.id ?? null }, { headers: { ...cors, "Cache-Control": "private, no-store" } });
}

/** GET /api/v1/catalog: every tool Harbor has, built from the repo's own lists. No secret, key or token in the answer. */
async function catalogRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const cors = bridgeCors(env, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" } });
  if (request.method !== "GET") return Response.json({ error: "read-only" }, { status: 405, headers: { ...cors, Allow: "GET" } });
  if (!(await memberOf(request, env, url))) return signedOut(env, cors);
  const listed = mcpServers(env.MCP_SERVERS);
  const all = withAppServers(listed, env as unknown as AppsEnv);
  // Approvals live in the LLD Agent's own storage. If they can't be read, no server is shown as approved.
  const states = await (async () => agentOf(env).toolGateStates(all.map((s) => s.name)))().catch(() => null);
  const catalog = await buildCatalog({ servers: env.MCP_SERVERS, own: all.slice(listed.length), notSetUp: all.filter((s) => ownAppNotSetUp(s, env as unknown as AppsEnv)).map((s) => s.name), gate: (n) => states?.[n] ?? null, token: (n) => (env as unknown as Record<string, string | undefined>)[tokenVar(n)] });
  return Response.json(catalog, { headers: { ...cors, "Cache-Control": "private, no-store" } });
}

/**
 * GET /api/v1/loadout (runway 29c, part 2): what each agent runs on and who pays. With ?agent= and a change (model, harness,
 * addSkills, removeSkills, addTools, removeTools; lists comma-separated) it answers with a card instead. Read-only: it changes
 * nothing. Built from models.ts routes, the skills list, the approved tool servers and seat records; no key, address or token.
 */
async function loadoutRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const g = await personGet(request, env, url);
  if (g instanceof Response) return g;
  try {
    const listed = mcpServers(env.MCP_SERVERS);
    const all = withAppServers(listed, env as unknown as AppsEnv);
    const states = await (async () => agentOf(env).toolGateStates(all.map((s) => s.name)))().catch(() => null);
    const cat = await buildCatalog({ servers: env.MCP_SERVERS, own: all.slice(listed.length), notSetUp: all.filter((s) => ownAppNotSetUp(s, env as unknown as AppsEnv)).map((s) => s.name), waitMs: 3000, gate: (n) => states?.[n] ?? null, token: (n) => (env as unknown as Record<string, string | undefined>)[tokenVar(n)] }).catch(() => null);
    const seats = await (async () => intakeOf(env).seatPosts())().catch(() => ({}));
    const tasks: Task[] = ["intake.read", "intake.score", "sprint.plan", "spec.write", "lld.answer"];
    const facts = factsFrom({
      routes: tasks.map((task) => ({ task, model: modelRoute(task, env as never).model })), skills: SKILLS.map((s) => ({ id: s.id, name: s.name })),
      tools: (cat?.entries ?? []).filter((e) => e.kind === "mcp").map((e) => ({ id: e.id, name: e.name, on: e.on === true, notSetUp: e.state.code === "not-reached" })),
      seats, now: Date.now(), routerVersion: ROUTER_VERSION,
    });
    const q = url.searchParams, list = (k: string) => (q.has(k) ? q.get(k)!.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
    if (q.has("agent")) {
      const change: Record<string, unknown> = {};
      for (const k of ["model", "harness"]) if (q.has(k)) change[k] = q.get(k);
      for (const k of ["addSkills", "removeSkills", "addTools", "removeTools"]) if (list(k)) change[k] = list(k);
      return g.say(200, { card: loadoutCard(facts, q.get("agent"), change), toolsRead: !!cat });
    }
    const r = loadoutScreen(facts);
    return g.say(200, { ...r, toolsRead: !!cat, leftOut: facts.leftOut });
  } catch {
    return g.say(502, { error: "Harbor can't build this screen right now." });
  }
}

const TALK_PATH = "/api/v1/talk";
/**
 * POST /api/v1/talk (runway 24): one recording (audio/*, at most 2 MB) from a signed-in person, 60 a day each. It goes to Whisper on
 * Workers AI and only words come back, for the text box. The sound and the words are never stored, logged or put in an error.
 * Nothing here reads the words: saying "approve" or "merge" only returns those words.
 */
async function talkRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const allowed = env.WEB_DOMAIN ? `https://${env.WEB_DOMAIN}` : "";
  const origin = request.headers.get("Origin"), originOk = !!allowed && origin === allowed;
  const cors = originOk ? bridgeCors(env, origin) : { Vary: "Origin" };
  const say: Say = (status, body, extra = {}) => Response.json(body, { status, headers: { ...cors, "Cache-Control": "no-store", ...extra } });
  if (request.method === "OPTIONS") {
    if (!originOk) return new Response(null, { status: 403, headers: { Vary: "Origin" } });
    return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" } });
  }
  if (request.method !== "POST") return say(405, { error: "POST only" }, { Allow: "POST, OPTIONS" });
  if (!originOk) return say(403, { error: "origin not allowed" });
  if (!/^audio\//i.test(request.headers.get("Content-Type") ?? "")) return say(415, { error: "audio only" });
  if (request.headers.get("Authorization")) return say(403, { error: "an agent's key is refused; sign in as a person" });
  const member = await memberOf(request, env, url);
  if (!member) return signedOut(env, cors);
  if (isAgent(member)) return say(403, { error: "an agent is refused; sign in as a person" });
  const declared = request.headers.get("Content-Length");
  if (sizeCheck(declared === null ? null : Number(declared)) === "too-big") return say(413, { error: "too-big", text: VOICE_LINES.tooBig });
  const audio = new Uint8Array(await request.arrayBuffer().catch(() => new ArrayBuffer(0)));
  const size = sizeCheck(audio.length);
  if (size === "too-big") return say(413, { error: "too-big", text: VOICE_LINES.tooBig });
  if (size !== "ok") return say(200, { kind: "silence", text: VOICE_LINES.silence });
  const used = await (async () => intakeOf(env).talkTake(member.id!, dayOf(Date.now()), DAILY_RECORDINGS))().then((n) => ({ n }), () => null);
  if (!used) return say(503, { error: "busy", text: VOICE_LINES.busy }); // the count could not be read: that is not "none used"
  if (used.n === null) return say(429, { error: "limit", text: VOICE_LINES.limit });
  // The gateway keeps what passes through it unless told not to: the sound and the words are kept nowhere. vad_filter drops silence, where Whisper makes words up.
  const gateway = (env.AI_GATEWAY ?? "default").trim();
  const options = gateway && gateway !== "off" ? { gateway: { id: gateway, collectLog: false, skipCache: true, metadata: { agent: "harbor", task: "voice.talk", data: "private" } } } : {};
  let out: unknown;
  try {
    out = await env.AI.run(WHISPER_MODEL as Parameters<Ai["run"]>[0], { audio: toBase64(audio), vad_filter: true } as never, options as never);
  } catch {
    return say(502, { error: "busy", text: VOICE_LINES.busy }); // no detail: an error must not carry the sound or the words
  }
  const h = heard(out);
  return h.kind === "words" ? say(200, { kind: "words", text: h.text }) : h.kind === "silence" ? say(200, { kind: "silence", text: VOICE_LINES.silence }) : say(502, { error: "unreadable", text: VOICE_LINES.unreadable });
}

const BRIEFING_PATH = "/api/v1/briefing";
/** GET: the briefing (?version= and ?rules= from the last one make an unchanged answer tiny). POST {do: in|out|finish|seen}. */
async function briefingRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const say: Say = (status, body, extra = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } });
  if (request.method !== "GET" && request.method !== "POST") return say(405, { error: "GET or POST" }, { Allow: "GET, POST" });
  if (!/^Bearer \S+$/.test(request.headers.get("Authorization") ?? "")) return say(401, { error: "send the agent's key as a bearer" });
  const headers = new Headers(request.headers); headers.delete("Cookie"); headers.delete("Origin");
  const member = await memberOf(new Request(request.url, { headers }), env, url);
  if (!member) return say(401, { error: "Harbor did not accept that key" });
  if (!isAgent(member)) return say(403, { error: "this is for agents" });
  const me = { id: member.id!, name: member.displayName ?? "an agent" };
  if (request.method === "GET") {
    const b = await (async () => (await intakeOf(env).briefing(me, { version: url.searchParams.get("version"), rules: url.searchParams.get("rules") })) as object)().catch(() => null);
    return b ? say(200, b) : say(502, { error: "Harbor can't make the briefing right now. Try again in a minute." });
  }
  const raw = await request.text().catch(() => "");
  let body: Record<string, unknown> | null = null;
  try { body = raw.length <= 6000 ? JSON.parse(raw) : null; } catch { body = null; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return say(400, { error: "send {do: in|out|finish|seen}" });
  const r = await (async () => (await intakeOf(env).clock(me, body!)) as { status: number; ok: boolean; text: string })().catch(() => null);
  return r ? say(r.status, r) : say(502, { error: "Harbor couldn't write that down. Try again in a minute." });
}

const APPROVE_PATH = "/api/v1/sprints/approve";
/** Counts for the Bridge's progress card (294). Same door as the list, a fraction of its size. */
const PROGRESS_PATH = "/api/v1/sprints/progress";

/** GET /api/v1/sprints (293): the plans' sprint list, with each one's builds and approval. It holds private plans, so people only. */
async function sprintsRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const cors = bridgeCors(env, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" } });
  if (request.method !== "GET") return Response.json({ error: "read-only" }, { status: 405, headers: { ...cors, Allow: "GET" } });
  const member = await memberOf(request, env, url);
  if (!member) return signedOut(env, cors);
  if (isAgent(member)) return Response.json({ error: "the plans are for people; an agent is refused" }, { status: 403, headers: { ...cors, "Cache-Control": "no-store" } });
  const data = await (async (): Promise<Record<string, unknown>> => (url.pathname === PROGRESS_PATH ? intakeOf(env).sprintProgress() : intakeOf(env).sprintList()))().catch(() => null);
  if (!data) return Response.json({ error: "Harbor can't read the sprint list right now." }, { status: 502, headers: { ...cors, "Cache-Control": "no-store" } });
  return Response.json(data, { headers: { ...cors, "Cache-Control": "private, no-store" } });
}

const SPRINT_ACTIONS = ["approve", "undo", "seen", "unseen", "broken"];
/** POST /api/v1/sprints/approve (293, 294): a person approves a sprint or says they saw it work, or takes either back. Records only: nothing starts here. */
async function sprintApproveRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const { say, member, body } = p;
  if (body?.action === "rule") { // the team's setting: done by itself once live, or a person checks each one
    const rule = body.rule;
    if (rule !== "live" && rule !== "person") return say(400, { error: "send {action: rule, rule: live|person}" });
    const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).setDoneRule(rule, member.id!, member.displayName ?? ""))().catch(() => null);
    return r ? say(r.status, { ok: r.ok, text: r.text }) : say(502, { error: "Harbor couldn't save that. Nothing changed. Try again in a moment." });
  }
  if (body?.action === "night") { // runway 284: the night shift's hours, or its stop switch
    const from = body.from, to = body.to, mins = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1440;
    if (body.on !== false && !(body.on === true && mins(from) && mins(to) && from !== to)) return say(400, { error: "send {action: night, on: false} or {action: night, on: true, from, to} in minutes" });
    const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).nightSay(body.on === true ? { kind: "on", startMinutes: from as number, stopMinutes: to as number } : { kind: "off" }, member.id!))().catch(() => null);
    return r ? say(r.status, { ok: r.ok, text: r.text }) : say(502, { error: "Harbor couldn't save that. Nothing changed. Try again in a moment." });
  }
  if (!body || typeof body.id !== "string" || !body.id || body.id.length > 40 || !SPRINT_ACTIONS.includes(body.action as string)) return say(400, { error: "send {id, action: approve|undo|seen|unseen|broken}" });
  if (body.action === "seen" || body.action === "unseen" || body.action === "broken") {
    const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => body.action === "broken" ? intakeOf(env).breakSprint(body.id as string, member.id!, member.displayName ?? "") : intakeOf(env).confirmSprint(body.id as string, body.action === "seen", member.id!, member.displayName ?? ""))().catch(() => null);
    return r ? say(r.status, { ok: r.ok, text: r.text }) : say(502, { error: "Harbor couldn't finish that. Nothing changed. Try again in a moment." });
  }
  const answer = await (async () => intakeOf(env).approveSprint(body.id as string, body.action as "approve" | "undo", member.id!, member.displayName ?? ""))().catch(() => null);
  if (!answer) return say(502, { error: "Harbor couldn't finish that. Nothing changed. Try again in a moment." });
  return say(answer.status, { ok: answer.ok, text: answer.text, approval: answer.approval ?? null });
}

const BUTTONS_PATH = "/api/v1/decide/buttons";
/** POST /api/v1/decide/buttons {id: "H-XXXXXX"}: fresh buttons for a waiting card whose old ones ran out. People only; it decides nothing. */
async function buttonsRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const id = p.body?.id;
  if (typeof id !== "string" || !/^H-[0-9A-Z]{4,12}$/.test(id)) return p.say(400, { error: "send {id}" });
  const message = await (async () => (await intakeOf(env).reopenButtons(id)) as object | null)().catch(() => undefined);
  if (message === undefined) return p.say(502, { error: "Harbor couldn't bring the buttons back." });
  return message ? p.say(200, { message }) : p.say(404, { error: "It isn't waiting any more." });
}

const PHONE_PATH = "/api/v1/phone/send";
const ID = /^[^\s/?#%\\]{1,120}$/u;
/**
 * POST /api/v1/phone/send (311): one idea, message or vote that was written with no signal. The key is made on the phone and kept
 * here 30 days: the same key again gives the first answer and sends nothing. The send itself goes to Rowboat as the person,
 * with their own sign-in. A vote carries the card version the person saw; a changed card is not counted.
 * thread: idea "<space>"; message "<space>" or "<space>/<root>"; vote "<space>/<poll message>" with card "<H-ID>:<answer>".
 * People only. Merge, deploy, spending, sign-in and settings are not here and never will be.
 */
async function phoneRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url, 200_000);
  if (p instanceof Response) return p;
  const b = p.body ?? {};
  const made = phonePut([], { key: b.key as string, kind: b.kind as "idea", thread: b.thread as string, text: b.text as string, card: b.card as string, cardVersion: b.cardVersion as string }, Date.now());
  if (!made.ok || (b.key as string).length > 200 || ((b.text as string | undefined)?.length ?? 0) > 60_000) return p.say(400, { error: made.ok ? "That is too long to send." : made.error });
  const item = made.item, who = p.member.id!;
  const [space, second] = item.thread.split("/"), extra = item.thread.split("/").length;
  if (!ID.test(space!) || extra > 2 || (second !== undefined && !ID.test(second))) return p.say(400, { error: "That thread can not be read." });
  const vote = item.kind === "vote" ? /^(H-[0-9A-Z]{4,12}):(\d{1,3})$/.exec(item.card!) : null;
  if (item.kind === "vote" && (!vote || !second)) return p.say(400, { error: "That vote can not be read." });
  if (item.kind === "idea" && second) return p.say(400, { error: "An idea goes to a space, not a thread." });

  const took = await (async () => intakeOf(env).phoneTake(who, item.key, Date.now(), item.kind === "vote"))().catch(() => null);
  if (!took) return p.say(503, { outcome: "no answer", error: "Harbor could not look the key up. Nothing was sent." });
  if (took.state === "done") return p.say(200, { ...took.answer, repeated: true });
  if (took.state === "busy") return p.say(409, { outcome: "no answer", error: "It is being sent from another window." });

  const keep = async (answer: { outcome: "sent" | "refused" | "card changed"; reason?: string; messageId?: string }) => {
    await (async () => intakeOf(env).phoneDone(who, item.key, answer))().catch(() => {}); // unsaved: the key stays in flight, and a later try says it could not tell
    return p.say(200, answer);
  };
  if (vote) {
    const now = await (async () => intakeOf(env).phoneVersion(vote[1]!))().catch(() => undefined);
    if (now === undefined) { await (async () => intakeOf(env).phoneRelease(who, item.key))().catch(() => {}); return p.say(503, { outcome: "no answer", error: "Harbor could not read the card." }); }
    if (now === null) return keep({ outcome: "refused", reason: "This card is not waiting any more. It may be decided already." });
    if (now !== String(item.cardVersion)) return keep({ outcome: "card changed", reason: "This card changed. Look again." });
  }
  const path = vote ? `/v1/spaces/${encodeURIComponent(space!)}/messages/${encodeURIComponent(second!)}/poll/votes` : `/v1/spaces/${encodeURIComponent(space!)}/messages`;
  const payload = vote ? { answerId: Number(vote[2]), action: "add", actingMode: "direct" } : { ...(second ? { threadRoot: second } : {}), body: item.text, actingMode: "direct" };
  const to = new URL(path, url);
  const sent = await proxyToHarbor(new Request(to, { method: "POST", headers: { ...bridgeAuthHeaders(request), "content-type": "application/json" }, body: JSON.stringify(payload) }), env, to).catch(() => null);
  // It never reached Rowboat, or Rowboat was not ready, or the sign-in ended: nothing was sent, the key is free, try again later.
  if (!sent || sent.status === 401 || sent.status === 429 || sent.status === 502 || sent.status === 503 || sent.status === 504) {
    await (async () => intakeOf(env).phoneRelease(who, item.key))().catch(() => {});
    return p.say(sent?.status === 401 ? 401 : 503, { outcome: "no answer", error: sent?.status === 401 ? "signed out" : "Rowboat did not answer." });
  }
  if (sent.ok) {
    const messageId = vote ? undefined : ((await sent.json().catch(() => null)) as { message?: { id?: unknown } } | null)?.message?.id;
    return keep({ outcome: "sent", ...(typeof messageId === "string" ? { messageId } : {}) });
  }
  if (sent.status >= 400 && sent.status < 500) return keep({ outcome: "refused", reason: `Not accepted (HTTP ${sent.status}).${vote ? " It may be closed already." : ""}` });
  return p.say(502, { outcome: "no answer", error: "Rowboat failed in the middle. Harbor can not tell if it was sent." }); // the key stays in flight; after a minute it comes back as "could not tell", never sent again
}

const IDEA_PATH = "/api/v1/idea";
/** POST /api/v1/idea {text, repo}: an idea with its repo picked (65). People only. It drafts a spec; approving it stays a separate tap. */
async function ideaRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const { text, repo } = p.body ?? {};
  if (typeof text !== "string" || !text.trim() || typeof repo !== "string") return p.say(400, { error: "send {text, repo}. A text is at most 5,000 letters." });
  const r = await (async () => (await intakeOf(env).saveIdea(text, repo, p.member.displayName ?? "someone")) as { status: number; ok: boolean; text: string; link?: string })().catch(() => null);
  return r ? p.say(r.status, r) : p.say(502, { error: "Harbor couldn't save that. Your text is still here." });
}

const CATCHUP_PATH = "/api/v1/catchup";
/** GET: catch me up, for the signed-in person only. POST {text}: the same words, simpler. Neither marks anything read. */
async function catchUpRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "POST" || (request.method === "OPTIONS" && request.headers.get("Access-Control-Request-Method") === "POST")) {
    const p = await personPost(request, env, url);
    if (p instanceof Response) return p;
    const text = p.body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 6000) return p.say(400, { error: "send {text}" });
    return p.say(200, intakeOf(env).simplerText(text));
  }
  const p = await personGet(request, env, url);
  if (p instanceof Response) return p;
  const text = await (async () => (await intakeOf(env).catchMeUp({ id: p.member.id ?? "", name: p.member.displayName ?? "someone", agent: false }, "app")) as string)().catch(() => null);
  return text === null ? p.say(502, { error: "Harbor couldn't read it. That is not the same as nothing changed." }) : p.say(200, { text });
}

const LATER_PATH = "/api/v1/decide/later";
/** POST /api/v1/decide/later {id, until}: put a waiting card off for yourself (ms), or bring it back (null). People only; it decides nothing. */
async function laterRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const id = p.body?.id, until = p.body?.until;
  if (typeof id !== "string" || !/^H-[0-9A-Z]{4,12}$/.test(id) || (until !== null && typeof until !== "number")) return p.say(400, { error: "send {id, until}" });
  const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).snooze(p.member.id!, id, until))().catch(() => null);
  return r ? p.say(r.status, { ok: r.ok, text: r.text }) : p.say(502, { error: "Harbor couldn't save that. Nothing changed." });
}

const PULL_PATH = "/api/v1/pull";
const PUSH_PATH = "/api/v1/push";
/** GET for a signed-in person, from the Harbor app only. */
async function personGet(request: Request, env: Env, url: URL): Promise<Response | { member: Member; say: Say }> {
  const cors = bridgeCors(env, request.headers.get("Origin"));
  const say: Say = (status, body) => Response.json(body, { status, headers: { ...cors, "Cache-Control": "private, no-store" } });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" } });
  if (request.method !== "GET") return Response.json({ error: "read-only" }, { status: 405, headers: { ...cors, Allow: "GET" } });
  const member = await memberOf(request, env, url);
  if (!member) return signedOut(env, cors);
  if (isAgent(member)) return say(403, { error: "this is for people; an agent is refused" });
  return { member, say };
}

/** GET /api/v1/pull?repo=owner/name&pr=12 (299): one pull request to read on a phone. A GET changes nothing. */
async function pullRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname.endsWith("/merge")) { // POST {repo, pr, sha}: a person on MERGE_MEMBERS merges what they were shown (305)
    const m = await personPost(request, env, url);
    if (m instanceof Response) return m;
    const b = m.body;
    if (typeof b?.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(b.repo) || !Number.isInteger(b.pr) || (b.pr as number) < 1 || typeof b.sha !== "string" || !/^[0-9a-f]{40}$/.test(b.sha)) return m.say(400, { error: "send {repo, pr, sha}" });
    const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).mergePull(b.repo as string, b.pr as number, b.sha as string, m.member.id ?? "", m.member.displayName ?? ""))().catch(() => null);
    return r ? m.say(r.status, { ok: r.ok, text: r.text }) : m.say(502, { error: "Harbor lost the answer. Look on GitHub before you try again." });
  }
  if (url.pathname.endsWith("/fix")) { // POST {repo, pr, sha, notes: [{path, line, text}]}: a person's review notes go back to the builder (304)
    const m = await personPost(request, env, url);
    if (m instanceof Response) return m;
    const b = m.body, notes = readNotes(b?.notes);
    if (typeof b?.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(b.repo) || !Number.isInteger(b.pr) || (b.pr as number) < 1 || typeof b.sha !== "string" || !/^[0-9a-f]{40}$/.test(b.sha) || !notes) return m.say(400, { error: b ? "send {repo, pr, sha, notes}" : "That is too long to send at once. Shorten a note." });
    const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).sendFix(b.repo as string, b.pr as number, b.sha as string, notes, m.member.id ?? "", m.member.displayName ?? ""))().catch(() => null);
    return r ? m.say(r.status, { ok: r.ok, text: r.text }) : m.say(502, { error: "Harbor lost the answer. Look on GitHub before you send it again." });
  }
  const p = await personGet(request, env, url);
  if (p instanceof Response) return p;
  const repo = url.searchParams.get("repo") ?? "", pr = Number(url.searchParams.get("pr"));
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(pr) || pr < 1 || pr > 9_999_999) return p.say(400, { error: "send repo=owner/name and pr=number" });
  const data = await (async (): Promise<Record<string, unknown> | null> => intakeOf(env).pullReview(repo, pr, p.member.id ?? null))().catch(() => undefined);
  if (data === undefined) return p.say(502, { error: "Harbor can't read that pull request right now." });
  return data ? p.say(200, data) : p.say(404, { error: "Harbor only opens pull requests from its own build repos." });
}

/** /api/v1/push (300): GET gives the key a browser subscribes with; POST {on: subscription} or {off: endpoint} for this device. */
async function pushRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "GET") {
    const g = await personGet(request, env, url);
    if (g instanceof Response) return g;
    const key = await (async () => intakeOf(env).pushKey())().catch(() => null);
    const quiet = await (async () => intakeOf(env).quietOf(g.member.id!))().catch(() => null);
    const focus = await (async () => intakeOf(env).focusOf(g.member.id!))().catch(() => 0);
    return key ? g.say(200, { key, quiet, focus }) : g.say(502, { error: "Harbor can't set up alerts right now." });
  }
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  if (p.body?.quiet) { // Settings → Quiet hours
    const q = readQuiet(p.body.quiet);
    if (!q) return p.say(400, { error: "Pick two different times." });
    const s = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).setQuiet(p.member.id!, q))().catch(() => null);
    return s ? p.say(200, { ok: s.ok, text: s.text }) : p.say(502, { error: "Harbor couldn't save that. Nothing changed." });
  }
  if (p.body?.focus !== undefined) { // Settings → Quiet for two hours
    if (!focusOk(p.body.focus)) return p.say(400, { error: "send whole minutes, at most 480" });
    const f = await (async (): Promise<{ status: number; ok: boolean; text: string; until: number }> => intakeOf(env).setFocus(p.member.id!, p.body!.focus as number))().catch(() => null);
    return f ? p.say(200, f) : p.say(502, { error: "Harbor couldn't save that. Nothing changed." });
  }
  if (typeof p.body?.test === "string") { // Settings → Send a test
    const t = await (async (): Promise<{ status: number; ok: boolean; text: string }> => intakeOf(env).pushTest((p.body!.test as string).slice(0, 1024), p.member.id!))().catch(() => null);
    return t ? p.say(200, { ok: t.ok, text: t.text }) : p.say(502, { error: "Harbor can't send alerts right now." });
  }
  const sub = p.body?.on ? readSub(p.body.on) : null, off = typeof p.body?.off === "string" ? p.body.off.slice(0, 1024) : null;
  if (!sub && !off) return p.say(400, { error: "send {on: subscription} or {off: endpoint}" });
  const r = await (async (): Promise<{ status: number; ok: boolean; text: string }> => (sub ? intakeOf(env).pushOn(sub, p.member.id!) : intakeOf(env).pushOff(off!, p.member.id!)))().catch(() => null);
  return r ? p.say(r.status, { ok: r.ok, text: r.text }) : p.say(502, { error: "Harbor couldn't save that. Nothing changed." });
}

const AGENTS_PATH = "/api/v1/agents";
/**
 * Agents at work (302). GET /api/v1/agents: every run with its steps. POST …/say {repo, number, text}: a follow-up to the builder.
 * POST …/stop {repo, run}: stop one builder run. Signed-in people only; an agent's key is refused for all three.
 */
async function agentsRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === AGENTS_PATH) {
    const g = await personGet(request, env, url);
    if (g instanceof Response) return g;
    const data = await (async (): Promise<Record<string, unknown>> => intakeOf(env).agentsLive())().catch(() => null);
    return data ? g.say(200, data) : g.say(502, { error: "Harbor can't see the agents right now." });
  }
  if (url.pathname === `${AGENTS_PATH}/builders`) { // runway 320: the list of builders (GET), and give / take back an order (POST). People only.
    if (request.method !== "POST") {
      const g = await personGet(request, env, url);
      if (g instanceof Response) return g;
      const view = await (async (): Promise<Record<string, unknown>> => intakeOf(env).buildersView())().catch(() => null);
      return view ? g.say(200, view) : g.say(502, { error: "Harbor could not read the builders. That is not the same as none." });
    }
    const b = await personPost(request, env, url);
    if (b instanceof Response) return b;
    const nums = Array.isArray(b.body?.numbers) ? (b.body!.numbers as unknown[]).filter((n): n is number => typeof n === "number") : [];
    if (b.body?.action === "take-back" && nums.length) {
      const r = await (async () => intakeOf(env).takeBackOrders(nums))().catch(() => null);
      return r ? b.say(r.status, { ok: r.ok, text: r.text }) : b.say(502, { error: "Harbor could not finish that. Look again before you retry." });
    }
    if (b.body?.action === "give" && typeof b.body.builder === "string" && nums.length === (b.body.numbers as unknown[]).length) {
      const r = await (async () => intakeOf(env).giveOrders(nums, b.body!.builder as string, b.member.displayName ?? ""))().catch(() => null);
      return r ? b.say(r.status, { ok: r.ok, text: r.text, message: r.message, results: r.results }) : b.say(502, { error: "Harbor could not finish that. Look again before you retry." });
    }
    return b.say(400, { error: "send {action: give|take-back, builder, numbers: [..]}" });
  }
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const { say, member, body } = p, repo = body?.repo;
  if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return say(400, { error: "send repo as owner/name" });
  type Said = { status: number; ok: boolean; text: string; link?: string };
  let done: (() => Promise<Said>) | null = null;
  if (url.pathname === `${AGENTS_PATH}/say` && Number.isInteger(body!.number) && (body!.number as number) > 0 && typeof body!.text === "string") done = async () => intakeOf(env).sayToRun(repo, body!.number as number, body!.text as string, member.displayName ?? "") as Promise<Said>;
  if (url.pathname === `${AGENTS_PATH}/stop` && typeof body!.run === "string" && /^\d{1,20}$/.test(body!.run)) done = async () => intakeOf(env).stopRun(repo, body!.run as string) as Promise<Said>;
  if (!done) return say(400, { error: "send {repo, number, text} to /say, or {repo, run} to /stop" });
  const r = await done().catch(() => null);
  return r ? say(r.status, { ok: r.ok, text: r.text, link: r.link ?? null }) : say(502, { error: "Harbor couldn't finish that. Look again in a moment before you retry." });
}

const SWITCH_PATH = "/api/v1/catalog/switch";
const SWITCH_ACTIONS = ["check", "on", "off"];

/**
 * POST /api/v1/catalog/switch (255, second slice): Check, Turn on and Turn off for an MCP server, by tap.
 * Order matters: method and Origin are refused before anything is read or run; an agent's key is refused for every
 * action; who may turn on is decided in the agent's brain (`mayResume`), never by the page. Same gate records as the
 * thread commands. No key, token or full address is in any answer.
 */
async function switchRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const p = await personPost(request, env, url);
  if (p instanceof Response) return p;
  const { say, member } = p;
  const body = p.body as { server?: unknown; action?: unknown; fingerprint?: unknown } | null;
  if (!body || typeof body.server !== "string" || typeof body.action !== "string" || !SWITCH_ACTIONS.includes(body.action)
    || (body.fingerprint !== undefined && typeof body.fingerprint !== "string")) return say(400, { error: "send {server, action: check|on|off, fingerprint?}" });
  const answer = await agentOf(env).toolSwitch({
    server: body.server, action: body.action as "check" | "on" | "off", ...(body.fingerprint ? { fingerprint: body.fingerprint } : {}),
    memberId: member.id!, name: member.displayName ?? "",
  }).catch(() => undefined);
  if (answer === undefined) return say(502, { error: "Harbor couldn't finish that. Reload the page to see how the server stands now." });
  if (!answer) return say(404, { error: "unknown tool server" });
  return say(answer.status, { ok: answer.ok, text: answer.text, fingerprint: answer.fingerprint });
}

const isAgent = (m: Member) => m.kind === "agent" || !!m.ownerId || !!m.agentKind;

/**
 * A tap from the Harbor app that changes something: POST, our own web origin, JSON, and a signed-in person.
 * Method and Origin are refused before anything is read or run; an agent's key is refused.
 */
async function personPost(request: Request, env: Env, url: URL, limit = 6000): Promise<Response | { say: Say; member: Member; body: Record<string, unknown> | null }> {
  const allowed = env.WEB_DOMAIN ? `https://${env.WEB_DOMAIN}` : "";
  const origin = request.headers.get("Origin");
  const originOk = !!allowed && origin === allowed;
  const cors = originOk ? bridgeCors(env, origin) : { Vary: "Origin" };
  const say: Say = (status, body, extra = {}) =>
    Response.json(body, { status, headers: { ...cors, "Cache-Control": "no-store", ...extra } });
  if (request.method === "OPTIONS") {
    if (!originOk) return new Response(null, { status: 403, headers: { Vary: "Origin" } });
    return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" } });
  }
  if (request.method !== "POST") return say(405, { error: "POST only" }, { Allow: "POST, OPTIONS" });
  if (!originOk) return say(403, { error: "origin not allowed" });
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("Content-Type") ?? "")) return say(415, { error: "JSON only" });
  if (request.headers.get("Authorization")) return say(403, { error: "an agent's key is refused; sign in as a person" });
  const member = await memberOf(request, env, url);
  if (!member) return signedOut(env, cors);
  if (isAgent(member)) return say(403, { error: "an agent is refused; sign in as a person" });
  const raw = await request.text().catch(() => "");
  let body: Record<string, unknown> | null = null;
  try { body = raw.length <= limit ? JSON.parse(raw) : null; } catch { body = null; }
  return { say, member, body: body && typeof body === "object" && !Array.isArray(body) ? body : null };
}

// ── GitHub webhook (630T) ───────────────────────────────────────────────────
//
// Repo → Settings → Webhooks: payload URL https://<APEX_DOMAIN>/_github/hook,
// content type application/json, secret = GITHUB_WEBHOOK_SECRET, events:
// Issues, Pull requests, Check suites, Workflow runs. Unsigned or wrongly
// signed deliveries are refused before anything is parsed.

async function githubHook(request: Request, env: Env): Promise<Response> {
  if (!env.GITHUB_WEBHOOK_SECRET) return new Response("webhook secret not set", { status: 503 });
  const raw = await request.text();
  if (!(await verifyGithubSignature(env.GITHUB_WEBHOOK_SECRET, raw, request.headers.get("x-hub-signature-256")))) {
    return new Response("bad signature", { status: 401 });
  }
  const event = request.headers.get("x-github-event") ?? "";
  if (event === "ping") return Response.json({ ok: true, pong: true });
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const result = await intakeOf(env).onGitHub(event, request.headers.get("x-github-delivery") ?? "", payload);
  return Response.json({ ok: true, result });
}

export async function verifyGithubSignature(secret: string, body: string, header: string | null): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7);
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// ── AI template library (read-only metadata) ────────────────────────────────
//
// GET https://<APEX_DOMAIN>/_templates lists the templates NEXUS Prime can start
// from. Static, answered by the Worker (never wakes the container), no secrets.
// First slice only: no customization, storage or workflow wiring yet.

export interface TemplateMeta {
  id: string;
  name: string;
  category: "research" | "slides" | "build" | "3d";
  description: string;
}

export const TEMPLATES_VERSION = "templates-v1";

export const TEMPLATES: readonly TemplateMeta[] = [
  { id: "deep-research", name: "Deep Research Brief", category: "research", description: "Gather sources on a topic and summarize findings with citations." },
  { id: "slide-deck", name: "Slide Deck Outline", category: "slides", description: "Turn notes or a brief into a titled, ordered slide outline." },
  { id: "project-starter", name: "Project Starter", category: "build", description: "Scaffold a GOAL issue: task, acceptance criteria and evidence." },
  { id: "3d-scene", name: "3D Scene Prompt", category: "3d", description: "Describe a 3D object or scene as a structured generation prompt." },
];

export function templatesRoute(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  return Response.json(
    { version: TEMPLATES_VERSION, templates: TEMPLATES },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}

// ── Grok Bot template registry (GOAL #63, S6; NP-FABRIC-REGISTRY) ───────────
//
// GET https://<APEX_DOMAIN>/api/grokbot/templates with `Authorization: Bearer <HARBOR_INTERNAL_KEY>`
// lists Grok Bot templates NEXUS Prime can integrate: one static sample in the shape grokbot.dev
// publishes (prompt / plugin / collection), plus our Grok Bot Guide playbooks (src/grok-bot-templates.ts).
// Static, answered by the Worker, no outbound calls. Not here: running plugins, per-user auth, UI.

export type GrokbotTemplateType = "prompt" | "plugin" | "collection" | "playbook";

export interface GrokbotTemplate {
  id: string;
  name: string;
  description: string;
  type: GrokbotTemplateType;
  /** Where the entry comes from. */
  source: "grokbot-sample" | "grok-guide";
}

export const GROKBOT_REGISTRY_VERSION = "grokbot-registry-v1";

/** A sample entry modeled on grokbot.dev's catalog (our wording; nothing is fetched from it). */
export const GROKBOT_SAMPLE_TEMPLATES: readonly GrokbotTemplate[] = [
  { id: "1", name: "Marketing Prompt", description: "For social media content generation", type: "prompt", source: "grokbot-sample" },
];

export const GROKBOT_TEMPLATES: readonly GrokbotTemplate[] = [
  ...GROKBOT_SAMPLE_TEMPLATES,
  ...GROK_BOT_TEMPLATES.map((t): GrokbotTemplate => ({
    id: `guide-${t.slug}`,
    name: `${t.function} playbook`,
    description: t.summary,
    type: "playbook",
    source: "grok-guide",
  })),
];

function bearerMatches(header: string | null, key: string | undefined): boolean {
  if (!key || !header) return false;
  const expected = `Bearer ${key}`;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < header.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function grokbotTemplatesRoute(request: Request, env: Pick<Env, "HARBOR_INTERNAL_KEY">): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (!env.HARBOR_INTERNAL_KEY) return Response.json({ error: "not_configured" }, { status: 503 });
  if (!bearerMatches(request.headers.get("Authorization"), env.HARBOR_INTERNAL_KEY)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  return Response.json(
    { version: GROKBOT_REGISTRY_VERSION, count: GROKBOT_TEMPLATES.length, templates: GROKBOT_TEMPLATES },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

// ── org creation shim ───────────────────────────────────────────────────────
//
// Harbor's POST /v1/orgs requires {name, slug}, but the Spaces web app sends
// only {name} (upstream version skew). When slug is missing, derive one from
// the name with Harbor's own rule: /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.

const RESERVED_SLUGS = new Set([
  "www", "api", "app", "apex", "internal", "admin", "mail", "smtp", "ftp",
  "auth", "oauth", "consent", "status", "docs", "help", "support", "billing",
]);

export function slugify(name: string): string {
  let slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (!slug) slug = "team";
  if (RESERVED_SLUGS.has(slug)) slug = `${slug}-team`;
  return slug;
}

async function withOrgSlug(request: Request): Promise<Request> {
  let body: Record<string, unknown>;
  try {
    body = (await request.clone().json()) as Record<string, unknown>;
  } catch {
    return request; // not JSON: let Harbor answer
  }
  if (typeof body.slug === "string" && body.slug.trim() !== "") return request;
  if (typeof body.name !== "string") return request;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, slug: slugify(body.name) }),
  });
}

// ── proxy ───────────────────────────────────────────────────────────────────

// ── Seat gate, watching only (runway 107, part 2) ───────────────────────────────────────────────────────────────────────────
const seatMembers = new Map<string, { member: Member | null; until: number }>();
/** Asks the seat gate about an agent's call after the response is on its way. All in waitUntil; the call itself is untouched. */
function watchSeat(request: Request, env: Env, ctx: ExecutionContext, url: URL): void {
  try {
    if (!env.AGENT_ORG || url.hostname !== `${env.AGENT_ORG}.${env.APEX_DOMAIN}` || !(url.pathname === "/mcp" || url.pathname.startsWith("/v1/"))) return;
    const auth = request.headers.get("Authorization") ?? "";
    if (!/^Bearer \S+$/.test(auth) || request.headers.get("Upgrade")) return;
    const method = request.method, hasBody = request.body !== null && method !== "GET" && method !== "HEAD";
    const length = Number(request.headers.get("Content-Length"));
    const tooBig = hasBody && length > MAX_WATCH_BODY;
    // A copy of the stream, read up to the limit and then dropped; Rowboat gets the original whole.
    const text = hasBody && !tooBig ? readCapped(request.clone().body!, MAX_WATCH_BODY) : Promise.resolve<string | null | undefined>(hasBody ? null : undefined);
    const headers = request.headers, path = url.pathname;
    ctx.waitUntil((async () => {
      const got = await text.catch(() => null);
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(auth)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      let hit = seatMembers.get(digest);
      if (!hit || hit.until < Date.now()) {
        const member = await memberOf(new Request(request.url, { headers }), env, url);
        if (seatMembers.size > 200) seatMembers.clear();
        hit = { member: member && isAgent(member) ? member : null, until: Date.now() + (member ? 60_000 : 5_000) };
        seatMembers.set(digest, hit);
      }
      if (!hit.member) return; // not an agent's key (or not known): a person is never checked
      await intakeOf(env).seatGate({ agent: true, who: hit.member.displayName ?? "", method, path, ...(got === null ? { skipped: true } : got === undefined ? {} : { body: got }) });
    })().catch(() => {}));
  } catch { /* watching never stops the call */ }
}

async function proxyToHarbor(request: Request, env: Env, url: URL): Promise<Response> {
  const isUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";

  // Harbor only accepts upgrades on /v1/live (ws.ts). Reject others at the edge
  // so they never wake the container.
  if (isUpgrade && url.pathname !== "/v1/live") {
    return new Response("WebSocket upgrades are only served on /v1/live", { status: 426 });
  }

  // Copy the request as-is (method, body stream, Upgrade/Connection,
  // Sec-WebSocket-*, Origin, Authorization, cookies) and add forwarding headers.
  const headers = new Headers(request.headers);
  headers.set("X-Forwarded-Host", url.host);
  headers.set("X-Forwarded-Proto", "https");
  const clientIp = request.headers.get("CF-Connecting-IP");
  if (clientIp) headers.set("X-Forwarded-For", clientIp);

  const upstream = new Request(request, { headers });

  try {
    // Return the container's Response object unchanged. Rebuilding it would
    // drop `webSocket` on a 101 and buffer MCP's SSE stream.
    return await getContainer(env.HARBOR, INSTANCE).fetch(upstream);
  } catch (err) {
    console.error(JSON.stringify({ msg: "container fetch failed", path: url.pathname, error: String(err) }));
    return Response.json(
      { code: "unavailable", message: "Harbor is starting or unavailable", retryable: true },
      { status: 503, headers: { "Retry-After": "5" } },
    );
  }
}

// ── Hyperdrive probe (edge pooling health) ──────────────────────────────────

async function dbProbe(request: Request, env: Env): Promise<Response> {
  if (!env.HARBOR_INTERNAL_KEY || request.headers.get("Authorization") !== `Bearer ${env.HARBOR_INTERNAL_KEY}`) {
    return new Response("Not found", { status: 404 });
  }
  const started = Date.now();
  const client = new Client({ connectionString: env.DATABASE.connectionString });
  try {
    await client.connect();
    const { rows } = await client.query("select now() as now, current_database() as db");
    return Response.json({ ok: true, via: "hyperdrive", ms: Date.now() - started, ...rows[0] });
  } catch (err) {
    return Response.json({ ok: false, via: "hyperdrive", error: String(err) }, { status: 502 });
  } finally {
    await client.end().catch(() => {});
  }
}

// ── Zero Trust (Cloudflare Access) JWT check ────────────────────────────────
//
// An Access application on the hostname is enforced by Cloudflare before the
// Worker runs. This check is the second lock: it rejects requests that reach
// the Worker without a valid Access token (workers.dev, a misconfigured
// policy). Scope is deliberately narrow: /mcp, /v1/live and the OAuth
// endpoints must stay reachable by mobile MCP clients, which authenticate with
// Harbor's own OIDC tokens and can't complete an Access login.

type Jwk = JsonWebKey & { kid: string };
let jwksCache: { keys: Jwk[]; fetchedAt: number } | undefined;

function needsAccess(env: Env, url: URL): boolean {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const paths = (env.ACCESS_PROTECTED_PATHS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (paths.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return true;
  return env.ACCESS_PROTECT_APEX === "true" && url.hostname === env.APEX_DOMAIN;
}

async function enforceAccess(request: Request, env: Env, url: URL): Promise<Response | undefined> {
  if (!needsAccess(env, url)) return undefined;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return new Response("Forbidden: Cloudflare Access token missing", { status: 403 });
  try {
    await verifyAccessJwt(token, env);
    return undefined;
  } catch (err) {
    return new Response(`Forbidden: ${String(err instanceof Error ? err.message : err)}`, { status: 403 });
  }
}

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function accessKeys(env: Env, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < 10 * 60_000) return jwksCache.keys;
  const team = env.ACCESS_TEAM_DOMAIN!.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs fetch failed (${res.status})`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyAccessJwt(token: string, env: Env): Promise<void> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("malformed token");
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h))) as { kid?: string; alg?: string };
  if (header.alg !== "RS256") throw new Error("unexpected alg");

  let jwk = (await accessKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await accessKeys(env, true)).find((k) => k.kid === header.kid); // key rotation
  if (!jwk) throw new Error("unknown signing key");

  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("bad signature");

  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(p))) as { aud?: string | string[]; exp?: number; nbf?: number };
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error("audience mismatch");
  if (!claims.exp || claims.exp < now) throw new Error("token expired");
  if (claims.nbf && claims.nbf > now + 60) throw new Error("token not yet valid");
}
