---
type: source
title: "Implement Hume Audio Decisions API integration for coding agents"
harbor_id: "url:https://dev.hume.ai/audio-decisions/docs/for-coding-agents"
url: "https://dev.hume.ai/audio-decisions/docs/for-coding-agents"
source: web
author: "dev.hume.ai"
captured: 2026-11-02
status: building
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
data_class: public-source
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/30"
pr: ""
spec: "[[specs/spec-2026-11-02-implement-hume-audio-decisions-api-integration-for-coding-ag]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Implement Hume Audio Decisions API integration for coding agents

[https://dev.hume.ai/audio-decisions/docs/for-coding-agents](https://dev.hume.ai/audio-decisions/docs/for-coding-agents) · dev.hume.ai

The document explains how to set up a coding agent to use the Hume Audio Decisions API, including installing a skill, pointing the agent to documentation, and connecting to an MCP server. It details how to make API requests, the types of questions that can be asked, and rules for formatting audio and questions to ensure accurate results.

## Takeaways
- Use the /llms.txt endpoint to access a documentation index and .md for markdown versions of pages.
- Install the Hume Audio Decisions skill using the CLI or manually for agents like Claude Code.
- Use the MCP server to let agents search and fetch documentation from dev.hume.ai.
- Structure API requests with multipart/form-data, including a JSON object for questions and an audio file.
- Use specific question types (noul, choice, score, span) with defined criteria and handle probabilities and spans in responses.

## Why it matters
This integration enables coding agents to process and analyze audio data, expanding their capabilities for tasks like voice command recognition and audio-based decision-making. It aligns with the current MVP focus on enhancing agent autonomy and reliability.

## Proposed
**Implement Hume Audio Decisions API integration for coding agents** — Create a capability in the NEXUS Prime system that allows coding agents to use the Hume Audio Decisions API. This involves setting up the skill, connecting to the MCP server, and defining the API request structure for audio processing.

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
