// Nemotron 3.5 Lightning as a model-routing candidate (H-68NQ2B, session S8; nodes NP-FABRIC-REGISTRY / ADAPTER / CONFORM).
// Describes the candidate and how it would be allowed to route under the current data rule. It makes no model call and
// does not change route() in src/models.ts, so ROUTER_VERSION stays as it is. Out of scope: training, GPUs, Switchyard.
import { NO_TRAINING, ROUTER_VERSION } from "./models";
import { routingNote } from "./routing-notes";

export const NEMOTRON_ROUTING_VERSION = "nemotron-routing-v1";

export interface NemotronCandidate {
  id: "nemotron-3.5-lightning";
  family: "NVIDIA Nemotron";
  provider: "nvidia";
  /** null until a model id is pinned from NVIDIA's docs. */
  model: string | null;
  /** Under the current data rule a provider outside NO_TRAINING may receive public source text only. */
  allowedData: "public" | "public+team";
  /** True only when a key is configured AND a router version routes a task to it. Always false in v1. */
  routed: false;
  keyConfigured: boolean;
}

export function nemotronCandidate(env: { NEMOTRON_API_KEY?: string } = {}): NemotronCandidate {
  const provider = "nvidia" as const;
  return {
    id: "nemotron-3.5-lightning",
    family: "NVIDIA Nemotron",
    provider,
    model: null,
    allowedData: (NO_TRAINING as readonly string[]).includes(provider) ? "public+team" : "public",
    routed: false,
    keyConfigured: !!env.NEMOTRON_API_KEY,
  };
}

/** GET/HEAD /_intake/model-routing/nemotron: the candidate and its note vs the live router. Caller checks the key. */
export function nemotronRoutingRoute(request: Request, env: { NEMOTRON_API_KEY?: string } = {}): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const candidate = nemotronCandidate(env);
  const body = JSON.stringify({
    ok: true,
    version: NEMOTRON_ROUTING_VERSION,
    router: ROUTER_VERSION,
    candidate,
    note: routingNote(candidate.id) ?? null,
  });
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { "content-type": "application/json" } });
}
