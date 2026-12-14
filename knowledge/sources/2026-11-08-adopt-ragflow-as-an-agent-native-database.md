---
type: source
title: "Adopt RAGFlow as an agent-native database"
harbor_id: "url:https://github.com/infiniflow/ragflow"
url: "https://github.com/infiniflow/ragflow"
source: web
author: "github.com"
captured: 2026-11-08
status: building
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
read: page
data_class: public-source
repo: "connordmcneely96/Nexus-Prime-AI-OS"
issue: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/issues/94"
pr: ""
spec: "[[specs/spec-2026-11-08-adopt-ragflow-as-an-agent-native-database]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Adopt RAGFlow as an agent-native database

[https://github.com/infiniflow/ragflow](https://github.com/infiniflow/ragflow) · github.com

RAGFlow is an open-source Retrieval-Augmented Generation (RAG) engine that evolved into a context infrastructure, designed to enhance large language models (LLMs) with agent-native capabilities. It provides tools for knowledge compilation, agentic retrieval, and integration with various data sources, supporting both local and cloud deployment.

## Takeaways
- Use agent-native architecture to enhance LLMs with context-aware capabilities.
- Leverage knowledge compilation templates to structure unstructured data into artifacts like Wikis, Graphs, and Mind Maps.
- Implement agentic retrieval with multiple thinking modes (Low, Medium, High, Ultra) for complex question answering.
- Utilize Docker for quick deployment and local development with configurable services.
- Integrate with heterogeneous data sources (PDFs, Excel, web pages, etc.) using built-in parsing and ingestion tools.

## Why it matters
RAGFlow provides agent-native context augmentation, which is critical for enhancing LLMs with structured knowledge and retrieval capabilities. This aligns with the current MVP focus on building a robust capability registry and improving agent autonomy.

## Proposed
**Adopt RAGFlow as an agent-native database** — Vendoring the SKILL.md folders from RAGFlow at a pinned commit to integrate it as an agent-native database for context augmentation.

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
