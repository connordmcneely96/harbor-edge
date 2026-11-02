# Adapting the Grok Bot 5-step guide to NEXUS Prime: recommendations

Based on `grov-bot-guide.md` and `nexus-prime-comparison.md`. **These are recommendations only.** Issue #26 rules out implementing them, creating agent workflows or tools, and changing orchestration code. Each one below would become its own GOAL card, sized for one bounded run.

Order is by value per effort. "Node" is the likely Nexus-Prime-AI-OS node, judged from the node name only. Confirm it in that repo.

## R1. A typed handoff that every agent writes (guide step 3)

- **What:** Turn the PR handoff note into a small typed record that every agent stop writes: builder, spec writer, sprint planner and, later, any specialist. Keep the human-readable note and add the record next to it (for example a fenced `json` block or an HTML comment in the PR body).
- **Proposed contract** (for a future spec, not for this PR):
  ```ts
  export interface AgentHandoff {
    harborId: string;            // e.g. "x:2090130749768786050"
    agent: string;               // route or agent name, e.g. "builder", "spec.write"
    objective: string;           // one line; the GOAL issue title when there is one
    artifacts: string[];         // URLs or repo paths
    evidence: { claim: string; proof: string }[]; // proof = URL, check run, or command output
    remains: string[];
    nextAction: { owner: "agent" | "person"; who?: string; action: string };
    stop: "complete" | "continue" | "blocked" | "budget_exhausted";
  }
  ```
- **Why:** Status back could then post *what's left* and *who acts next* to the card thread, not just "PR opened / checks passed". A future Chief could also read it.
- **Size:** S–M. **Node:** `NP-FACTORY-DOD`.
- **Check:** a test parses a sample PR body into `AgentHandoff`. Status back posts `nextAction` into the card's thread.

## R2. Three-run proof before anything goes on a schedule (guide step 5)

- **What:** A rule (first in AGENTS.md, later in code) that a **new or changed scheduled agent job** (intake route, sprint planner, a new specialist) needs **three clean manual runs** before its cron is enabled. Each run's evidence is linked in the PR. "Clean" = stop state `complete`, nothing outside its limits, no repeated failure.
- **Phone-friendly path:** use `@LLD Agent run intake` (or a `workflow_dispatch`) three times. Paste the three status links into the PR.
- **Why:** CI proves code compiles and unit tests pass. It doesn't prove the agent's behavior repeats. A bad scheduled run is seen by the whole team.
- **Size:** S (doc rule) → M (a lock that refuses to enable the schedule without three recorded passes). **Node:** `NP-FACTORY-DOD-LOCK`.
- **Check:** the PR template / AGENTS.md has the rule. Later, the lock reports `0/3`, `1/3`… in `/_intake/status`.

## R3. Good and bad examples per workflow (guide step 3, "teach")

- **What:** Keep a short `knowledge/examples/<route>.md` per model route (`intake.read`, `intake.score`, `spec.write`, `sprint.plan`, `lld.answer`). Each has 2–3 **good** examples and 2–3 **bad** examples, each with the expected behavior. Draw them from real cards and specs in `knowledge/`: for instance a spec that failed the gate, or a thin X post caught by the unreadable-source guard.
- **Why:** The guards exist as regexes and rules, but the models never see examples of where the lines are. Few-shot examples lower gate failures and revise loops, which saves Workers AI spend.
- **Constraint:** examples sent to Gemini must be public text only (router-v1 data rule). Private-space cards never go in shared example files.
- **Size:** S per route. **Node:** `NP-CORE-ORCH` (prompt assets) or `NP-FABRIC-REGISTRY`.
- **Check:** each file exists, and the gate-failure rate on `spec.write` is compared over two weeks before and after.

## R4. Agent and tool registry (guide steps 3–4)

- **What:** One table, then a typed file, listing each agent/route: role, model route, allowed tools (MCP tools, GitHub scopes, external readers), data class, and weekly cap. Today this is spread across `src/models.ts`, AGENTS.md and workflow files.
- **Why:** It gives the guide's "team of specialists" a single source of truth, and a Chief (R5) would need it to route work. It also makes least privilege something a reviewer can check.
- **Size:** S (doc table) → M (code that reads the table instead of hard-coded routes). **Node:** `NP-FABRIC-REGISTRY`.
- **Check:** every route in `router-v1` appears in the registry. A test fails if a route is missing.

## R5. A Chief agent, kept behind the human gate (guide step 2)

- **What:** A coordinating agent that takes an **approved** GOAL with effort M or more, splits it into S-sized child issues, sends each to the right builder or specialist (via R4), and closes the parent when every child's `AgentHandoff` (R1) is `complete`.
- **Keep from Harbor:** the deterministic spec gate and the person's ✅ stay **in front of** the Chief. The Chief never approves its own work, never deploys and never edits `.github/` or secrets. Lane caps and pause apply to its child issues.
- **Why later:** It depends on R1 (typed handoffs to read) and R4 (registry to route by). It also adds model spend and a new way to fail. Build it only after R1–R4 and its own three-run proof (R2).
- **Size:** L. Split it before carding. **Node:** `NP-CORE-ORCH`.

## Not recommended

- **Replacing the human ✅ with the Chief.** The guide's Chief decides on its own. Harbor deliberately keeps a person on approval and merge (AGENTS.md: builders never mark their own work complete). Keep it that way.
- **Running 24/7 without caps.** The guide's "24/7" framing doesn't fit our cost limits. Keep the scheduled runs, the per-agent weekly USD caps and `INTAKE_DAILY_CAP`.
- **Adopting Grok Bot itself.** The guide is useful for its *structure*. Its tooling doesn't fit our stack (Cloudflare Workers, Workers AI / Gemini via AI Gateway, Claude builders) or our phone-only operation.

## Suggested order

1. R1 typed handoff (S–M)
2. R2 three-run rule, doc first (S)
3. R4 registry, doc first (S)
4. R3 example files, one route at a time (S each)
5. R5 Chief agent: split into several cards after 1–4 land (L)
