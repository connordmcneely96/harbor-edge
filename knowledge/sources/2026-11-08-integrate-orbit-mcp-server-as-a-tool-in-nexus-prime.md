---
type: source
title: "Integrate Orbit MCP Server as a Tool in NEXUS Prime"
harbor_id: "url:https://github.com/coollabsio/orbit"
url: "https://github.com/coollabsio/orbit"
source: web
author: "github.com"
captured: 2026-11-08
status: built
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
read: page
data_class: team-note
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/116"
pr: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/pull/63"
spec: "[[specs/spec-2026-11-08-integrate-orbit-mcp-server-as-a-tool-in-nexus-prime]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Integrate Orbit MCP Server as a Tool in NEXUS Prime

[https://github.com/coollabsio/orbit](https://github.com/coollabsio/orbit) · github.com

Orbit is a self-hosted workspace for teams that combines tasks, docs, chat, and mail into one app, with AI integration via an MCP server. It runs as a single binary with support for SQLite or Postgres, and can be deployed with Docker.

## Takeaways
- Use the MCP server for AI integration without exposing data outside your server.
- Deploy with Docker using the provided image: ghcr.io/coollabsio/orbit:latest.
- Leverage SQLite or Postgres for data storage, and S3 for backups.
- Integrate with GitHub, Notion, Asana, Linear, and Trello for data import and sync.
- Use the provided Rust and Bun tooling for development and testing.

## Why it matters
Orbit's MCP server can enhance NEXUS Prime's AI integration by providing a self-hosted workspace with task, doc, chat, and mail management, all with AI support. This aligns with the need for secure, internal AI tooling that doesn't expose data externally.

## Proposed
**Integrate Orbit MCP Server as a Tool in NEXUS Prime** — Add Orbit's MCP server as a tool in NEXUS Prime, allowing it to be used for AI integration without exposing data outside the server. This involves configuring it as a tool within the system and ensuring it adheres to NEXUS Prime's security and policy requirements.

## Our note
> <

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-MCP-IN]] · [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
