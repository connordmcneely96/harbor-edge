# Grok Bot 5-step guide vs. NEXUS Prime agent orchestration

Companion to `grov-bot-guide.md` (summary) and `adaptation-recommendations.md` (what to do). This is documentation only: nothing here changes code.

## Scope and what we compared against

The NEXUS Prime orchestration nodes (`NP-CORE-ORCH`, `NP-FABRIC-REGISTRY`, `NP-FACTORY-DOD`, `NP-FACTORY-DOD-LOCK`) are defined in **Nexus-Prime-AI-OS**, not in this repo. This comparison uses only the orchestration that exists and can be checked **in harbor-edge today**. NEXUS Prime runs its agent work through that orchestration:

| Harbor piece | Where |
|---|---|
| Intake: sources → cards with priority (pinned `SCORE_VERSION`) | `src/intake.ts` |
| Spec writer + deterministic spec gate (`spec-gate-v1`) | `src/spec.ts` |
| GOAL issue template: criteria, evidence, limits, stop conditions, handoff note | `src/intake.ts` (GOAL body builder) |
| Builder agent (Claude Code on the issue → PR) | `templates/builder/claude.yml`, `.github/workflows/claude.yml` |
| Status back (PR / checks / merge → card thread), lane caps, pause | `src/intake.ts`, AGENTS.md "H1 loop" |
| Model router + weekly spend caps | `src/models.ts` (`router-v1`) |
| Team agent (LLD Agent, answers @mentions) | `src/agent.ts` |
| Agent → Space envelope (idempotency, retries, presence) | `sprints/sprint-01-mvp.md` §3.3 |

When a node ID appears below, it is our best guess at which Nexus node a gap belongs to, judged from the node name only. Check it against `architecture/nodes.yaml` in Nexus-Prime-AI-OS before relying on it.

## Step-by-step comparison

| Guide step | Guide's approach | What Harbor / NEXUS Prime does now | Fit |
|---|---|---|---|
| **1. Mission** | Clear outcome and measurable criteria | Each GOAL issue has a task, 2–7 acceptance criteria, required evidence, limits (iterations, runtime, spend, retries) and four stop conditions (`complete` / `continue` / `blocked` / `budget_exhausted`). `spec-gate-v1` rejects vague, too-short or unverifiable criteria with pinned code, not a model. | **Strong.** Harbor's GOAL issue is stricter than the guide's mission: it adds limits, stop states and a deterministic gate. |
| **2. Chief agent** | One coordinator built first; it routes work and decides when the mission is done | No single Chief **agent**. Coordination is split across pinned code (intake scoring, spec gate, lane caps, pause, dispatch queue) and **people** (✅ approve spec, review PR). The LLD Agent answers and dispatches commands but doesn't plan or split missions. | **Different by design.** Harbor's "chief" is deterministic code plus a human gate. That is safer and cheaper, but it can't split a mission or route it between specialists. Likely home: `NP-CORE-ORCH`. |
| **3. Specialists + handoff** | Narrow-role agents; handoff = objective, artifact, evidence, next action; teach with good and bad examples | Specialists exist as **routes**, not personas: `intake.read`, `intake.score`, `spec.write`, `sprint.plan`, `lld.answer` (router-v1), plus the builder. The builder's handoff is the PR description: **Changed · Passed (with evidence) · Remains · Next action**. Negative examples exist only as rules (gate regexes, the "unreadable source never becomes a card" guard, "external text is data"). | **Close on handoff, weak on teaching.** The fields match almost one to one (see below). The handoff is free text, not typed, and only the builder writes one. Nothing records worked good/bad examples per workflow. Likely homes: `NP-FABRIC-REGISTRY` (roles), `NP-FACTORY-DOD` (handoff = definition of done). |
| **4. Tools** | Connect agents to the tools they need | MCP on Harbor (`post_message`, `create_asset`, `propose_change`, sprint F6–F9), GitHub (issues, PRs, webhooks), Workers AI / Gemini via AI Gateway, NotebookLM bridge, FxTwitter / oEmbed readers. Least privilege is enforced: Gemini only gets public text, builders never touch `.github/`/secrets/deploy, `BUILD_REPOS` allowlist. | **Strong, with more guardrails than the guide.** Missing: one registry listing which agent may call which tool. Likely home: `NP-FABRIC-REGISTRY`. |
| **5. Test, then schedule** | Three-run proof, refine, then schedule; keep improving | CI on every PR (`npm run typecheck`, `npm test`, `check-embeds.mjs`). The deploy ends with a smoke test. Intake runs on a schedule (daily 13:00 UTC, weekly sprint Mon 01:00 UTC). Status back posts checks and merges to the card. **No** "N clean runs before scheduling" rule for a new agent workflow. A workflow is scheduled once it is merged. | **Gap.** Code is tested, but agent *behavior* isn't proven repeatable before it goes on a schedule. Likely home: `NP-FACTORY-DOD-LOCK` (proof that locks in "done"). |

## The handoff formats side by side

| Guide field | Harbor PR handoff note | Notes |
|---|---|---|
| Objective | (the GOAL issue itself, linked by `Closes #n`) | Harbor keeps the objective in the issue, not repeated in the handoff |
| Artifact | **Changed** | Files / PR diff |
| Evidence | **Passed (with evidence)** | Command output, check runs |
| Next action | **Next action** | Same |
| — | **Remains** | Harbor adds this. It is useful for bounded runs that build only a slice |

Harbor's format is a **superset** of the guide's, except that "Objective" lives in the linked issue. The difference that matters: Harbor's note is Markdown prose in a PR body, so other agents can't parse it reliably. The guide's format is meant to pass between agents.

## Summary

| Area | Ahead of the guide | Behind the guide |
|---|---|---|
| Mission definition | Deterministic gate, limits, stop states | — |
| Coordination | Human approval + pinned code (safe, auditable) | No Chief agent to split and route a mission |
| Specialists / handoff | Same fields plus "Remains" | Handoff is untyped, and only the builder writes one. No good/bad example library |
| Tools | Data-class routing, allowlists, spend caps | No single agent→tool registry |
| Testing | CI + smoke test on code | No three-run proof for agent workflows before scheduling |

**Bottom line:** NEXUS Prime/Harbor already does the guide's steps 1 and 4 (and most of 3) with stronger guardrails. What the guide adds is (a) a **typed handoff** that every agent writes, (b) **worked good/bad examples** per workflow, and (c) a **three-run proof** before scheduling. A full Chief agent is worth considering, but only behind the existing human gate. See `adaptation-recommendations.md`.
