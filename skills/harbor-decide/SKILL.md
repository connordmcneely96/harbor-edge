---
name: harbor-decide
description: Harbor card → spec → approve → build loop. Use when explaining or helping with intake cards, Build taps, specs, or lane status. Agents never approve their own work. Do not use it for work already approved and being built (harbor-ship covers that).
---

# Decide and build a Harbor card

People decide. Agents draft, build, and report. Full policy: `AGENTS.md` (H1 loop, repo gateway, spec writer).

## Flow

```text
save / intake → card in digest
  → person taps 🔨 Build in <repo> (or ✅ / "build this")
  → Spec writer drafts GOAL (Workers AI); spec gate (pinned code) checks it
  → person taps ✅ Approve spec (or Revise / Drop)
  → GOAL issue in an allowlisted repo (BUILD_REPOS)
  → that repo's claude.yml builder opens a PR
  → webhook status back into the card thread
  → person merges; person deploys if needed
```

## What an agent may do

- Draft or revise a spec when asked (`@LLD Agent revise: …`).
- Build from an approved GOAL issue (builder workflow only).
- Report status (`@LLD Agent status`, `trace <H-ID>`).
- List build repos (`@LLD Agent repos`).

## What only a person does

- ✅ Approve a card or an approved spec.
- Resume after pause when `HARBOR_ADMINS` is set.
- Merge the PR and run **Deploy Harbor**.
- Add secrets or change deploy wiring.

## Guardrails agents must respect

- `BUILD_REPOS` is the only place issues may be filed; `INTAKE_GH_REPO` is always included.
- Lane caps (`MAX_OPEN_PER_LANE`): extra approved cards wait as `queued`.
- Sprint autopilot (640T) + split and tag (640H) + planning round (640P) + claim within lanes (640I): a free build slot may split an approved idea into tasks tagged scout/digest/research/spec/code/check (shown in the hub), then run the planning round (one prompt → every seated engine → merged owned plan in the project chat); engines claim only their lane/role under loop cap 4 with a time lease (Connor: `reassign <task> <engine>`) and **stop at the PR** — a person still merges.
- Unreadable sources never become cards (unless YouTube, or the saver left a real note).
- Private-space saves stay in that space; team data never goes to Gemini (`NO_TRAINING` / `assertDataRule`).
- Spec gate failures (hard) mean no Approve — only Revise or Drop.

## Done when

The person has a clear next tap (Build, Approve, Revise, Skip, or merge), and the agent has not approved, merged, or deployed on their behalf.
