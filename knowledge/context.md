# Team context for the daily intake

The intake reads this file before judging each saved video, post or link. Edit it from the GitHub app whenever your priorities change; the next run uses it.

## Who we are
Two founders building from our phones with AI agents (Claude, Gemini, ChatGPT). Engine = Creator A (backend, agents, infra). UI = Creator B (canvas, mobile UX).

## Where builds land
Approved items become GOAL.md issues in **Nexus-Prime-AI-OS**. The intake reads the MVP sessions, progress and registry from that repo automatically, so this file only needs what the repo doesn't say.

## This workspace (harbor-edge)
A shared Rowboat Spaces workspace (self-hosted Harbor on Cloudflare, repo harbor-edge) where we and our agents:
- talk in Spaces and @mention agents that reply in threads
- point agents at GitHub repos and review their PRs and artifacts on mobile
- turn research (X, YouTube, NotebookLM) into prioritized sprint items automatically

## Umbrella program: NEXUS Prime
An AI business operating system for tech/engineering/STEM services (the top Fiverr/Upwork niches): agents that automate client acquisition, deliverable fulfillment and ongoing operations. Cloudflare-native (Workers, D1, KV, R2, Durable Objects), Next.js, Supabase Auth.

## What counts as high priority
- P0: unblocks the current sprint's acceptance criteria (see sprints/sprint-01-mvp.md)
- P1: makes agents more autonomous or reliable, or cuts our cost or time
- P2: interesting, not now
- skip: hype, beginner content, or unrelated to the above

## Reference: agent-graph patterns (Grok Bot 5-step guide)
The 5-step guide by codila (@0xCodila; Harbor ID `x:2090130749768786050`) defines missions with measurable criteria, starts with a Chief agent, adds specialists who hand off work as objective / artifact / evidence / next action, connects tools, and runs a three-run proof before scheduling. We documented it in `grok-bot-guide.md`, `nexus-prime-comparison.md` and `adaptation-recommendations.md` (in `docs/grok-bot-guide/`). Relevance to NEXUS Prime: our GOAL issues and spec gate already cover the mission step. Our gaps are a typed handoff every agent writes, good/bad examples per route, a three-run proof before scheduling, and an agent/tool registry (Nexus nodes `NP-CORE-ORCH`, `NP-FABRIC-REGISTRY`, `NP-FACTORY-DOD`, `NP-FACTORY-DOD-LOCK`). Score new items that close one of these gaps as P1 (more reliable agents). Generic "build a 24/7 agent army" content stays P2 or skip.

## AI template library endpoint (first slice)
`GET https://<APEX_DOMAIN>/_templates` (apex host only; answered by the edge Worker, never wakes the container, no key) returns `{"version":"templates-v1","templates":[{id,name,category,description}, …]}`. The list is static in `src/worker.ts` (`TEMPLATES`): Deep Research Brief, Slide Deck Outline, Project Starter, 3D Scene Prompt. It is the first step toward a template-based system for NEXUS Prime (Nexus nodes `NP-FABRIC-REGISTRY`, `NP-FACTORY-PACKS`). Not yet built: template customization ("remix"), storage, and wiring into NEXUS Prime workflows. Score items that add those as P2 unless a sprint needs them.

## Grok Bot template registry endpoint (first slice)
`GET https://<APEX_DOMAIN>/api/grokbot/templates` with `Authorization: Bearer <HARBOR_INTERNAL_KEY>` (apex host only; answered by the edge Worker, never wakes the container; 401 without the key, 503 if the key isn't set) returns `{"version":"grokbot-registry-v1","count":N,"templates":[{id,name,description,type,source}, …]}`. `type` is `prompt` / `plugin` / `collection` / `playbook`. The list is static in `src/worker.ts` (`GROKBOT_TEMPLATES`): one sample in grokbot.dev's shape (`{"id":"1","name":"Marketing Prompt","description":"For social media content generation","type":"prompt"}`) plus the Grok Bot Guide playbooks from `src/grok-bot-templates.ts` (ids `guide-<slug>`). It is for NEXUS Prime integration (Nexus nodes `NP-FABRIC-REGISTRY`, `NP-FABRIC-ADAPTER`). Not yet built: fetching live entries from grokbot.dev, running plugins, per-user auth, NEXUS Prime UI. Score items that add those as P2 unless a sprint needs them.

## Constraints
- Everything must be operable from an Android phone; nothing that needs a personal computer.
- Prefer free or cheap: Cloudflare, Gemini free tier, GitHub Actions.
