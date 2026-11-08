// Routing notes (H-68NQ2B, session S8): pinned, human-readable notes on model routing candidates.
// A note explains a candidate; it never changes which model a job uses. That is src/models.ts route(),
// and changing it means bumping ROUTER_VERSION in its own PR.

export interface RoutingNote {
  candidate: string;
  /** The router the note compares against (the live ROUTER_VERSION when it was written). */
  comparedTo: string;
  status: "candidate" | "routed";
  summary: string;
  differences: readonly string[];
  openQuestions: readonly string[];
}

export const ROUTING_NOTES: readonly RoutingNote[] = [
  {
    candidate: "nemotron-3.5-lightning",
    comparedTo: "router-v3",
    status: "candidate",
    summary:
      "Nemotron 3.5 Lightning (NVIDIA Nemotron family) is listed as a routing candidate only. router-v3 still sends every job " +
      "to Workers AI open models (or Gemini for public intake reads), and nothing calls Nemotron yet.",
    differences: [
      "Provider: router-v3 uses Workers AI (in NO_TRAINING) and Gemini (public text only); Nemotron would be a third provider reached over its own API.",
      "Data rule: Nemotron is not in NO_TRAINING, so under router-v3's rule it could receive public source text only, never plans, notes or threads.",
      "Gateway and cost: router-v3 calls go through AI Gateway with list prices in PRICES; Nemotron has no pinned price, so costUsd would treat it as expensive.",
      "Keys: router-v3 needs no extra secret for Workers AI; Nemotron would need a NEMOTRON_API_KEY secret wired by the deploy workflow.",
    ],
    openQuestions: [
      "The exact model id and endpoint, taken from NVIDIA's own docs (not pinned here so nothing is invented).",
      "Whether NVIDIA's API trains on prompts, which decides if Nemotron may join NO_TRAINING.",
      "Which task (if any) it should take over; doing so is router-v4.",
    ],
  },
];

export function routingNote(candidate: string): RoutingNote | undefined {
  return ROUTING_NOTES.find((n) => n.candidate === candidate);
}
