// Say only what is proven: words for a delivery (runway 148, part 1)
// Pure: the caller passes the time in. No network, no model.

export type State =
  | "researched" | "drafted" | "implemented" | "tested here" | "checks green"
  | "merged" | "deployed" | "seen working" | "blocked" | "waiting for a yes";

const ORDER: State[] = ["researched", "drafted", "implemented", "tested here", "checks green", "merged", "deployed", "seen working"];

export interface Receipt { kind: string; link: string; at: number; commit?: string; }

/** The highest state the receipts prove. With `head`, a receipt tied to another commit proves nothing. */
export function proven(receipts: Receipt[], head?: string): State | "not known" {
  let highest = -1;
  for (const r of receipts) {
    if (head !== undefined && r.commit !== undefined && r.commit !== head) continue;
    const idx = ORDER.indexOf(r.kind as State);
    if (idx > highest) highest = idx;
  }
  return highest < 0 ? "not known" : ORDER[highest];
}

export function checkWords(text: string, state: State | "not known"): { claims: string[]; honest: string[] } {
  const claims: string[] = [];
  const honest: string[] = [];
  const lower = text.toLowerCase();
  const at = ORDER.indexOf(state as State); // -1 for not known / blocked / waiting
  if (lower.includes("shipped") && at < ORDER.indexOf("deployed")) {
    claims.push("shipped");
    honest.push("not shipped yet");
  }
  if (lower.includes("done") && at < ORDER.indexOf("seen working")) {
    claims.push("done");
    honest.push("not checked yet");
  }
  return { claims, honest };
}

export function readout(items: { made?: string; stuck?: string }[]): string {
  return items.slice(0, 14).map((i) => `${i.made || ""} ${i.stuck || ""}`.trim()).join("\n") || "nothing";
}
