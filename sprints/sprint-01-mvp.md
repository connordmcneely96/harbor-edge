# Sprint 01 — Harbor Edge MVP

| | |
|---|---|
| **Sprint window** | Mon 2026-10-26 → Fri 2026-11-06 (2 weeks) |
| **Goal** | A Harbor org reachable at `https://<slug>.<APEX_DOMAIN>`: REST, live WebSocket and MCP all served through the Cloudflare edge, used from a phone by one human and one agent in the same Space. |
| **Engine owner** | Creator A — Claude (Worker gateway, container, data, MCP, agent bridge) |
| **UI Canvas owner** | Creator B — Grok (mobile/web canvas, live feed, presence, asset editor) |
| **Source of truth for wire types** | `rowboat/apps/harbor/packages/protocol` (`@rowboat/spaces-protocol`, zod). The TS below is a pinned subset for planning. Code imports the package and never redeclares it. |
| **Harbor commit** | `rowboat@________` (pin at sprint start) |

---

## 1. Architecture at a glance

```
 Phone (Claude app / browser / Canvas PWA)
        │  HTTPS + WSS
        ▼
 Cloudflare edge ── Access (apex admin + /internal only)
        │
 Worker  harbor-edge  (src/worker.ts)
   ├─ /_edge/health, /_edge/db   ← answered at the edge (Hyperdrive probe)
   ├─ Upgrade: websocket on /v1/live ──┐
   ├─ /mcp (POST + SSE)  ──────────────┤ X-Forwarded-Host / -Proto stamped
   └─ /*  (REST /v1/*, apex, OAuth) ───┤
                                       ▼
 HarborContainer (DO-backed, max_instances = 1, Node 22, :4272)
   ├─ Postgres ──▶ Neon pooler   (DATABASE_URL)
   └─ Blobs    ──▶ R2 S3 API     (BLOBS_S3_*)
```

**Invariants this sprint must not break**

1. **One container instance.** Harbor's live hub is in-memory, so scaling out splits WebSocket subscribers.
2. **The Worker never rebuilds a container `Response`.** Rebuilding drops `webSocket` on 101s and buffers SSE.
3. **Org = hostname.** The Worker always forwards `X-Forwarded-Host`.
4. **Zero Trust never sits in front of `/mcp`, `/v1/live`, `/.well-known/*` or the OAuth routes.** Mobile MCP clients can't complete an Access login; Harbor OIDC is the auth there.

---

## 2. Feature Matrix

Status: ☐ not started · ◐ in progress · ☑ done · ⛔ blocked. Priority: P0 = MVP-blocking.

| # | Feature | Engine — Creator A (Claude) | UI Canvas — Creator B (Grok) | Contract between them | Pri | Status |
|---|---|---|---|---|---|---|
| F1 | Edge deploy | `setup.sh` green on CI; container builds from `apps/harbor/Dockerfile`; `/healthz` 200 through the Worker | — | `https://<APEX_DOMAIN>/healthz` | P0 | ☐ |
| F2 | Org routing | Wildcard route + proxied DNS; `X-Forwarded-Host` verified by creating an org on the apex and hitting `<slug>.` | Org picker reads the org list from the apex | REST: apex "my orgs" | P0 | ☐ |
| F3 | Auth | OIDC issuer wired (`AUTH_ISSUER`, `AUTH_PUBLISHABLE_KEY`); consent page renders behind the edge | Login → consent → token storage on mobile; token refresh | Bearer token on REST + WS | P0 | ☐ |
| F4 | Live feed | `/v1/live` upgrade survives the proxy; 101 + frames verified with `wscat` | WS client: subscribe with `afterOffset`, replay, reconnect with backoff | `ClientFrame` / `ServerFrame` (§3.1) | P0 | ☐ |
| F5 | Presence | — (pass-through) | Typing / viewing / `agent_working` indicators | `presence` frames (§3.1) | P1 | ☐ |
| F6 | Messages | MCP `post_message` from an agent lands as a `message` event | Render stream + threads, composer, `summary`-first long bodies | `SpaceEvent.message` (§3.2) | P0 | ☐ |
| F7 | Assets / Canvas | MCP `create_asset`, `read_asset`, `propose_change` (merge + conflict paths) | Canvas editor: open asset, show version, live `change` events, conflict banner | `AgentProposeChange` (§3.3) | P0 | ☐ |
| F8 | Agent ↔ Space bridge | `AgentToSpaceMessage` envelope → MCP calls; idempotency key; retries on `conflict` | Agent attribution chip (`actingMode: agent`, `agentName`) | §3.3 envelope | P0 | ☐ |
| F9 | Mobile MCP gateway | `/mcp` reachable from Claude mobile as a custom connector; OAuth discovery returns `https://<slug>.<apex>/...` URLs (not localhost) | Short "connect your agent" screen with the org's MCP URL | MCP URL format | P0 | ☐ |
| F10 | Whiteboard relay | — (pass-through) | Ephemeral `whiteboard` frames for the canvas cursor + strokes | `whiteboard` frame (§3.1) | P2 | ☐ |
| F11 | Blobs | R2 bucket + S3 keys as secrets; upload limit set | Image/file drop on canvas → upload → `propose_change` with `blob` | Blob hash (sha256) | P1 | ☐ |
| F12 | Ops | `/_edge/db` Hyperdrive probe; `wrangler tail` JSON logs; `/internal/stats` behind key + Access | — | — | P1 | ☐ |
| F13 | api-anything adapter (NEXUS Prime, #49) | `src/adapter/api-anything.ts`: registry entry + website operation → MCP tool / HTTP request (pure, no calls, no secrets). Next: list it on `/_intake/status`, MCP bridge, conformance tests | — | `ApiAnythingOperation`, `McpToolDef` | P2 | ◐ |

> **Note: Grok Bot 5-step guide research (issue #26, P2, not MVP-blocking).** `grok-bot-guide.md`, `nexus-prime-comparison.md` and `adaptation-recommendations.md` (in `docs/grok-bot-guide/`) compare a published 5-step agent-graph guide (mission → Chief agent → specialists + handoff → tools → three-run proof) with our orchestration. It adds **no** rows or scope to this matrix. Where it touches the matrix: **F8** (Agent ↔ Space bridge) is the natural carrier for the typed `AgentHandoff` record proposed in recommendation R1. The bridge's idempotency and retry rules already match the guide's reliability advice. **F6/F7** (MCP `post_message`, `propose_change`) are the tools a future Chief/specialist team would use (R4/R5). The recommendations are for Sprint 02+ cards, not this sprint.

---

## 3. Interface schemas (TypeScript)

### 3.1 Live socket frames — `wss://<slug>.<apex>/v1/live`

Mirrors `events.ts`. One socket per org, with per-space subscriptions and offset-based catch-up.

```ts
// ── ids (opaque strings on the wire) ─────────────────────────────────────────
export type SpaceId = string;
export type MemberId = string;
export type MessageId = string;
export type AssetId = string;
export type ChangeSetId = string;
export type StreamOffset = string;       // opaque, monotonic per space; compare only by equality
export type ISODateTime = string;        // RFC 3339

export type PresenceState = 'viewing' | 'typing' | 'agent_working' | 'agent_idle' | 'idle';
export type ActingMode = 'direct' | 'agent' | 'scheduled';

export interface Attribution {
  memberId: MemberId;
  actingMode: ActingMode;
  /** Display-only label ("Claude Code"); never an identity. */
  agentName?: string;
}

// ── client → server ─────────────────────────────────────────────────────────
export type ClientFrame =
  | { kind: 'subscribe'; spaceId: SpaceId; afterOffset?: StreamOffset } // omit afterOffset = live from head
  | { kind: 'unsubscribe'; spaceId: SpaceId }
  | { kind: 'presence'; spaceId: SpaceId; state: PresenceState; threadRootId?: MessageId }
  | { kind: 'whiteboard'; spaceId: SpaceId; boardId: AssetId; payload: unknown };

// ── server → client ─────────────────────────────────────────────────────────
export type ServerFrame =
  | { kind: 'event'; spaceId: SpaceId; offset: StreamOffset; at: ISODateTime; event: SpaceEvent }
  | { kind: 'presence'; spaceId: SpaceId; memberId: MemberId; state: PresenceState; threadRootId?: MessageId; at: ISODateTime }
  | { kind: 'subscribed'; spaceId: SpaceId; fromOffset: StreamOffset }   // replay starts right after this
  | { kind: 'error'; spaceId?: SpaceId; code: string; message: string };
```

### 3.2 Space events the Canvas must render (subset of `SpaceEvent`)

```ts
export interface Message {
  id: MessageId;
  spaceId: SpaceId;
  threadRoot?: MessageId;
  author: Attribution;
  body: string;                 // ≤ 65 536 chars
  summary?: string;             // show first, "Show more" for body
  postedAt: ISODateTime;
  offset: StreamOffset;
  replyCount: number;
  editedAt?: ISODateTime;
  deletedAt?: ISODateTime;      // tombstone: body === ''
  mentions: MemberId[];
  anchorChangeSetId?: ChangeSetId;
}

export interface ChangeSet {
  id: ChangeSetId;
  spaceId: SpaceId;
  assetId: AssetId;             // lineage key
  // …full shape in changeset.ts; content is fetched via read_asset, never carried here
}

/** Sprint-01 subset. Unknown `type`s MUST be ignored, not crash the client. */
export type SpaceEvent =
  | { type: 'message'; message: Message }
  | { type: 'change'; changeSet: ChangeSet }
  | { type: 'message_edited'; [k: string]: unknown }
  | { type: 'message_deleted'; [k: string]: unknown }
  | { type: 'membership'; action: 'joined' | 'left' | 'removed'; [k: string]: unknown }
  | { type: 'reaction'; action: 'added' | 'removed'; [k: string]: unknown };
```

### 3.3 Agent → Space envelope (Engine-owned, new this sprint)

This is the one new contract. Whatever drives an agent (Claude, a webhook, a scheduled job) emits an `AgentToSpaceMessage`; the Engine bridge turns it into Harbor MCP calls on `https://<slug>.<apex>/mcp` and returns an `AgentToSpaceResult`. The `op` payloads match the MCP tool inputs in `mcp.ts` exactly.

```ts
export interface AgentToSpaceEnvelope<Op extends AgentOp> {
  /** Client-generated UUID; the bridge dedupes on it for 24h (retries are safe). */
  idempotencyKey: string;
  org: { slug: string };                 // → host <slug>.<APEX_DOMAIN>
  spaceId: SpaceId;
  actor: { agentName: string };          // display label; identity comes from the OAuth token
  sentAt: ISODateTime;
  op: Op;
}

export type AgentOp = PostMessageOp | ProposeChangeOp | CreateAssetOp | SetPresenceOp;

/** MCP tool `post_message`. */
export interface PostMessageOp {
  kind: 'post_message';
  threadRoot?: MessageId;                // omit = new root in the stream
  body: string;                          // 1..65 536
  summary?: string;                      // required by convention when body > ~10 lines
}

/** MCP tool `propose_change`: full new content against the version you read. */
export interface ProposeChangeOp {
  kind: 'propose_change';
  assetId: AssetId;
  baseVersion: number;                   // the version returned by read_asset
  newContent?: string;                   // exactly one of newContent | blob
  blob?: string;                         // sha256 of an uploaded blob
  reason: string;                        // one line, shown in history forever
}

/** MCP tool `create_asset`: new files are born here, never via propose_change. */
export interface CreateAssetOp {
  kind: 'create_asset';
  path: string;
  newContent?: string;                   // exactly one of newContent | blob
  blob?: string;
  reason: string;
}

/** Sent over /v1/live by the bridge's socket, not MCP. */
export interface SetPresenceOp {
  kind: 'presence';
  state: Extract<PresenceState, 'agent_working' | 'agent_idle'>;
  threadRootId?: MessageId;
}

export type AgentToSpaceMessage = AgentToSpaceEnvelope<AgentOp>;

export type AgentToSpaceResult =
  | { ok: true; idempotencyKey: string; kind: 'post_message'; messageId: MessageId; threadRoot?: MessageId }
  | { ok: true; idempotencyKey: string; kind: 'propose_change'; outcome: 'applied' | 'merged'; version: number; mergedContent?: string }
  | { ok: true; idempotencyKey: string; kind: 'create_asset'; assetId: AssetId; version: number }
  | { ok: true; idempotencyKey: string; kind: 'presence' }
  | { ok: false; idempotencyKey: string; kind: 'propose_change'; outcome: 'conflict'; currentVersion: number; currentContent: string }
  | { ok: false; idempotencyKey: string; error: { code: string; message: string; retryable: boolean } };
```

**Bridge rules (Engine)**

- On a `conflict`, re-read and re-propose at most **2** times, then surface the `conflict` result. Never force-replace text.
- Set presence `agent_working` before the first MCP call and `agent_idle` after the last call or after 30 s of silence.
- `retryable: true` errors (including the edge's 503 while the container cold-starts) back off at 1 s, then 2 s, then 4 s. Give up after the third retry.

---

## 4. Acceptance criteria

### Edge / Engine (Creator A)

- [ ] `setup.sh` completes on a clean `ubuntu-latest` runner with only the documented env vars set; exit 0.
- [ ] `setup.sh` in Termux with `HARBOR_IMAGE` set deploys the Worker without Docker.
- [ ] `curl https://<apex>/healthz` → `200 {"ok":true}`; `curl https://<apex>/_edge/health` → `200` without waking the container.
- [ ] `curl -H "Authorization: Bearer $HARBOR_INTERNAL_KEY" https://<apex>/_edge/db` → `{"ok":true,"via":"hyperdrive"}`.
- [ ] Creating org `acme` on the apex makes `https://acme.<apex>/v1/...` resolve to that org; an unknown slug returns Harbor's `404 no org on this domain`.
- [ ] `wscat -c wss://acme.<apex>/v1/live -H "Authorization: Bearer …"` gets a 101, and a `subscribe` frame is answered with `subscribed`.
- [ ] A WebSocket upgrade on any other path returns `426` from the edge, and `wrangler tail` shows no container start.
- [ ] The live socket stays open ≥ 30 min idle with client pings, with no proxy-induced close.
- [ ] MCP `initialize` + `tools/list` against `https://acme.<apex>/mcp` succeeds. The SSE stream arrives incrementally (first byte < 1 s after the server writes it).
- [ ] OAuth/MCP discovery documents return `https://acme.<apex>` URLs, never `localhost:4272`.
- [ ] Claude mobile adds `https://acme.<apex>/mcp` as a custom connector, completes OAuth, and posts a message in a Space.
- [ ] `max_instances = 1` is verified: two concurrent clients on different networks see each other's events.
- [ ] Container restart (redeploy) → clients reconnect with `afterOffset` and receive no gaps and no duplicates.
- [ ] Access policy is applied to the apex admin and `/internal/*`; `/internal/stats` without an Access token → `403` from the Worker.
- [ ] No secret appears in `wrangler.toml`, the repo, CI logs or `wrangler tail`.
- [ ] Grok Bot Guide templates (#61, `src/grok-bot-templates.ts`): test `test-grok-templates-parsed` in `npm test` passes — every template in `GUIDE_TEMPLATE_SOURCES` parses (slug, function, summary, ≥1 step, tools), slugs are unique, and marketing / sales / engineering / recruiting are present. Malformed templates (no slug, unknown key, list item outside `steps:`) are rejected. `curl "https://<apex>/_intake/grok-templates?key=…"` → `200 {"ok":true,"count":6,"templates":[{"slug","function","summary"}…]}`; `?slug=engineering` returns its steps.

### UI Canvas (Creator B)

- [ ] Login → consent → token persisted; cold app start goes straight to the last org.
- [ ] Space feed renders `message`, `change`, `membership`, `reaction` events; unknown event types are ignored without error.
- [ ] Reconnect with exponential backoff (cap 30 s) resumes from the last rendered `offset`.
- [ ] Presence: typing indicator ≤ 500 ms after a remote `typing` frame; `agent_working` shows a distinct agent badge.
- [ ] Canvas opens a text asset, shows its version, and live-updates on a `change` event for that `assetId`.
- [ ] A local edit against a stale version shows the conflict banner with "re-apply on latest".
- [ ] Usable one-handed at a 360 × 800 viewport; no horizontal scroll.

### Joint demo (sprint review)

- [ ] On a phone, a human posts "@agent draft the roadmap" in Space *Roadboard*.
- [ ] The agent (Claude via MCP) shows `agent_working`, calls `propose_change` on `roadmap.md`, and posts a `summary`-first reply.
- [ ] The Canvas shows the new roadmap version live, without a refresh.
- [ ] End-to-end time from human post to visible change is under 20 s, excluding model think time.

---

## 5. Risks & decisions log

| Date | Item | Decision / mitigation |
|---|---|---|
| 2026-10-25 | Spec asked for 512 MB / 1 vCPU | Not a valid custom shape (min 3 GiB/vCPU). Using `{vcpu 1, 3072 MiB}` with Node heap capped at 512 MB; `basic` is the fallback if cost matters more than CPU. |
| 2026-10-25 | Hyperdrive for the container | Hyperdrive bindings work only in the Workers runtime. Container → Neon **pooler** directly; Hyperdrive serves edge-side reads and probes. |
| 2026-10-25 | Single instance | Required by Harbor's in-memory hub. Revisit if load demands it (needs a shared pub/sub in Harbor). |
| 2026-10-25 | Termux has no Docker | Image built on CI (`wrangler containers build … --push`); Termux deploys with `HARBOR_IMAGE`. |
| | | |

## 6. Out of scope (Sprint 02+)

Multi-region, horizontal scale, Harbor platform agents (Replicas/Agent37/Conductor), push notifications, a custom Access policy per org, and offline Canvas edits.
