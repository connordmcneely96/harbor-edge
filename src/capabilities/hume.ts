// Capability registry entry: Hume AI Decision Model API (NEXUS Prime node NP-FABRIC-REGISTRY).
// Metadata only. The adapter (NP-FABRIC-ADAPTER) and conformance tests (NP-FABRIC-CONFORM) come later.
// Source: https://www.hume.ai/products/decision-model-api
// Not imported by the Worker yet, so setup.sh doesn't embed it (AGENTS.md rule 2 covers embedded files).

/** Data contract from the GOAL issue (#28). */
export interface CapabilityRegistryEntry {
  name: string;
  description: string;
  provider: string;
  type: "api";
  cost: number;
  risk: "low" | "medium" | "high";
  healthCheck: () => Promise<boolean>;
}

/** What a caller sends and gets back. Descriptive only; the adapter will validate it. */
export interface HumeDecisionSchema {
  input: { audio: "url | base64"; questions: "string[]" };
  output: { answers: "{ question: string; probability: number /* 0..1 */ }[]" };
}

/** What the capability needs before it may run. */
export interface CapabilityPerms {
  /** Secret names (GitHub Actions / Worker secrets). Never the values. */
  secrets: string[];
  /** Hosts it calls. */
  egress: string[];
  /** The data it sends out of our boundary. */
  dataSent: string;
  /** Data classes it may receive (see the models.ts data rule). */
  allowedData: ("public" | "team" | "private")[];
}

export interface HumeCapabilityEntry extends CapabilityRegistryEntry {
  id: string;
  version: string;
  docsUrl: string;
  /** Estimated USD per call. `costVerified: false` = placeholder, not from Hume's price list. */
  costVerified: boolean;
  /** Why the risk level was chosen. */
  riskReason: string;
  schema: HumeDecisionSchema;
  perms: CapabilityPerms;
  health: { url: string; timeoutMs: number; upWhen: string };
}

export const HUME_API_BASE = "https://api.hume.ai";
export const HUME_HEALTH_TIMEOUT_MS = 5000;

export interface HealthOptions {
  fetch?: typeof fetch;
  apiKey?: string;
  timeoutMs?: number;
  url?: string;
}

/**
 * True when Hume's API answers at all: any HTTP status below 500 (a 401/404 without a key still
 * means the service is up). False on 5xx, network error or timeout. Never throws.
 */
export async function humeHealthCheck(opts: HealthOptions = {}): Promise<boolean> {
  const f = opts.fetch ?? fetch;
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers["X-Hume-Api-Key"] = opts.apiKey;
  try {
    const res = await f(opts.url ?? HUME_API_BASE, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? HUME_HEALTH_TIMEOUT_MS),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

export const humeDecisionModel: HumeCapabilityEntry = {
  id: "hume.decision-model",
  version: "0.1.0",
  name: "Hume AI Decision Model API",
  description:
    "Ask specific questions about an audio clip (emotion, speaker count, background speech, …) and get a probability per answer. For audio analysis, voice-agent decision layers and voice-model evaluation.",
  provider: "Hume AI",
  type: "api",
  cost: 0,
  costVerified: false,
  risk: "medium",
  riskReason: "Sends audio (possibly people's voices) to a third-party vendor; read-only, no side effects.",
  docsUrl: "https://www.hume.ai/products/decision-model-api",
  schema: {
    input: { audio: "url | base64", questions: "string[]" },
    output: { answers: "{ question: string; probability: number /* 0..1 */ }[]" },
  },
  perms: {
    secrets: ["HUME_API_KEY"],
    egress: ["api.hume.ai"],
    dataSent: "audio clip + question text",
    allowedData: ["public", "team"],
  },
  health: { url: HUME_API_BASE, timeoutMs: HUME_HEALTH_TIMEOUT_MS, upWhen: "HTTP status < 500" },
  healthCheck: () => humeHealthCheck(),
};

export default humeDecisionModel;
