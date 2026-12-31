// The first line decides, and some things always go to a person (runway 153, part 1).
// Pure: no network, no model.
export function readFirstLine(text: string, kind: "build" | "review" | "approver"): string {
  const line = text.split("\n")[0]?.trim().toUpperCase() || "";
  if (kind === "build" && (line === "READY" || line === "BLOCKED")) return line;
  if (kind === "review" && (line === "PASS" || line === "CHANGES")) return line;
  if (kind === "approver" && (line === "APPROVE" || line === "ESCALATE")) return line;
  return "not a verdict";
}

export function mustAsk(files: string[], _diffFacts: unknown): { ask: boolean; file?: string } {
  const always = ["package.json", "money", "signin", "permissions", "database", "deploy", "email", "live"];
  for (const f of files) {
    if (always.some((a) => f.includes(a))) return { ask: true, file: f };
  }
  return { ask: false };
}
