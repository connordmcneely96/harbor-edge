---
type: source
title: "Integrate reverse-engineering and software recreation capabilities into NEXUS Prime"
harbor_id: "url:https://github.com/storytold/craft-anything"
url: "https://github.com/storytold/craft-anything"
source: web
author: "github.com"
captured: 2026-11-03
status: built
priority: P1
wsjf: 7.8
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
data_class: team-note
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/45"
pr: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/pull/30"
spec: "[[specs/spec-2026-11-03-integrate-reverse-engineering-and-software-recreation-capabi]]"
tags: [harbor/source, harbor/web, session/S8]
---

# Integrate reverse-engineering and software recreation capabilities into NEXUS Prime

[https://github.com/storytold/craft-anything](https://github.com/storytold/craft-anything) · github.com

Craft Anything is an open-source tool that allows users to reverse-engineer and recreate software by analyzing its structure and behavior. It uses a combination of inspection tools, AI agents, and a Rust-based engine to study existing applications and generate new versions based on user instructions.

## Takeaways
- Use a clean-room or deep mode approach to reverse-engineer software without accessing internal code or files.
- Leverage AI coding agents like Claude Code or GitHub Copilot to build new projects based on user prompts.
- Utilize the CLI and MCP tools for agent-driven workflows, enabling automation and integration with external systems.
- Implement a four-step process (Study → Build → Check → Ready) to systematically recreate software with iterative refinement.
- Integrate WebAssembly for browser-based reverse-engineering and tool execution, expanding the tool's accessibility and use cases.

## Why it matters
This tool aligns with NEXUS Prime's goal of automating software development and reverse-engineering. It could be integrated into the software factory to allow users to recreate software based on analysis and user instructions, enhancing the capabilities of the system.

## Proposed
**Integrate reverse-engineering and software recreation capabilities into NEXUS Prime** — Integrate the reverse-engineering and software recreation capabilities of the 'Craft Anything' tool into NEXUS Prime, allowing users to recreate software based on analysis and user instructions. This would enhance the capabilities of the system and support the software factory.

## Our note
> @LLD Agent <

## Links
- Session: [[S8]]
- Nodes: [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
