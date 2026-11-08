---
type: source
title: "Integrate 'api-anything' as a NEXUS Prime adapter for website-to-API conversion"
harbor_id: "url:https://github.com/goodnight000/api-anything"
url: "https://github.com/goodnight000/api-anything"
source: web
author: "github.com"
captured: 2026-11-04
status: built
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-REGISTRY]]"]
lane: engine
effort: M
access: team
data_class: public-source
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/49"
pr: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/pull/32"
spec: "[[specs/spec-2026-11-04-integrate-api-anything-as-a-nexus-prime-adapter-for-website]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Integrate 'api-anything' as a NEXUS Prime adapter for website-to-API conversion

[https://github.com/goodnight000/api-anything](https://github.com/goodnight000/api-anything) · github.com

The 'api-anything' project on GitHub enables agents to turn any website into a callable API by learning from the site's frontend, allowing for self-healing when the site changes. It operates without proxies, keeps secrets local, and shares learned operations across users.

## Takeaways
- Use headless browsers to learn website interactions and convert them into API calls.
- Implement self-healing mechanisms by leveraging community-shared fixes for site changes.
- Store and share API operations in a decentralized catalog without exposing sensitive data.
- Use plain HTTP for fast, low-cost API calls, with fallbacks to browser-based requests when needed.
- Integrate with agents using MCP (Model-Client Protocol) to enable seamless API call execution.

## Why it matters
This project aligns with the NEXUS Prime goal of enabling agents to interact with external systems and services. By turning any website into an API, it enhances the agent's ability to perform tasks that require external data or functionality, which is crucial for the MVP session S6.

## Proposed
**Integrate 'api-anything' as a NEXUS Prime adapter for website-to-API conversion** — Implement 'api-anything' as a NEXUS Prime adapter that allows agents to turn any website into a callable API. This includes integrating it with the NEXUS Fabric registry and ensuring it conforms to the MCP protocol for seamless agent interaction.

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]] · [[NP-FABRIC-MCP-IN]] · [[NP-FABRIC-REGISTRY]]
