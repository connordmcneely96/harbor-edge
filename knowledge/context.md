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

## Constraints
- Everything must be operable from an Android phone; nothing that needs a personal computer.
- Prefer free or cheap: Cloudflare, Gemini free tier, GitHub Actions.
