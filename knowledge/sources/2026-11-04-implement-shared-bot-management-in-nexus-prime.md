---
type: source
title: "Implement Shared Bot Management in NEXUS Prime"
harbor_id: "url:https://docs.x.ai/grok-bot/team-bots"
url: "https://docs.x.ai/grok-bot/team-bots"
source: web
author: "docs.x.ai"
captured: 2026-11-04
status: built
priority: P0
wsjf: 10
session: "[[S6]]"
nodes: ["[[NP-CORE-ORCH]]", "[[NP-CORE-GATE]]", "[[NP-SHELL-AGENTS]]", "[[NP-SHELL-CONVO]]"]
lane: ui
effort: M
access: team
data_class: team-note
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/59"
pr: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/pull/43"
spec: "[[specs/spec-2026-11-04-implement-shared-bot-management-in-nexus-prime]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Implement Shared Bot Management in NEXUS Prime

[https://docs.x.ai/grok-bot/team-bots](https://docs.x.ai/grok-bot/team-bots) · docs.x.ai

The document explains how to create, share, and manage bots within the Grok Bot platform, specifically focusing on shared bots that can be used by team members. It outlines the process of sharing bots, access controls, privacy settings, and how bots interact with apps, secrets, and user accounts.

## Takeaways
- Shared bots can be managed and accessed by team members, with access controlled through specific permissions and roles (e.g., Collaborator or Manager).
- Bots shared with a team run in the cloud and cannot be shared if they are running on a local computer.
- Each user's chat with a shared bot remains private, and the bot can save team-wide knowledge without storing personal data.
- Bots can use both the owner's and individual user's apps and secrets, with user consent required for personal accounts.
- Admins can manage shared bots through the Cursor dashboard, including auto-adding bots to team members' sidebars.

## Why it matters
This is relevant for the current MVP session as it provides insights into managing shared bots, which can be integrated into NEXUS Prime's agent collaboration and team management features. It highlights the importance of access controls, privacy, and team-wide knowledge sharing, which aligns with the goals of the NEXUS Prime platform.

## Proposed
**Implement Shared Bot Management in NEXUS Prime** — Create a feature in NEXUS Prime that allows users to create, share, and manage bots within teams. This includes setting access controls, managing privacy settings, and ensuring that bots can interact with apps, secrets, and user accounts while maintaining data privacy.

## Our note
> @LLD Agent [

## Links
- Session: [[S6]]
- Nodes: [[NP-CORE-ORCH]] · [[NP-CORE-GATE]] · [[NP-SHELL-AGENTS]] · [[NP-SHELL-CONVO]]
