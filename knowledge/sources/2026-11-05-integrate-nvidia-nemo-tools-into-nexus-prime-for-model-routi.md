---
type: source
title: "Integrate NVIDIA-NeMo tools into NEXUS Prime for model routing and training"
harbor_id: "url:https://github.com/NVIDIA-NeMo"
url: "https://github.com/NVIDIA-NeMo"
source: web
author: "github.com"
captured: 2026-11-05
status: built
priority: P1
wsjf: 7.8
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
read: page
data_class: public-source
repo: "connordmcneely96/harbor-edge"
issue: "https://github.com/connordmcneely96/harbor-edge/issues/102"
pr: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/pull/60"
spec: "[[specs/spec-2026-11-05-integrate-nvidia-nemo-tools-into-nexus-prime-for-model-routi]]"
tags: [harbor/source, harbor/web, session/S8]
---

# Integrate NVIDIA-NeMo tools into NEXUS Prime for model routing and training

[https://github.com/NVIDIA-NeMo](https://github.com/NVIDIA-NeMo) · github.com

The NVIDIA-NeMo GitHub page showcases a collection of open-source tools and libraries designed for building, training, and deploying large language models (LLMs) and AI agents. It includes projects like Switchyard for model routing, Nemotron for model development, and various tools for reinforcement learning, data anonymization, and model evaluation.

## Takeaways
- Use Switchyard to route traffic between different LLM providers while maintaining API compatibility for flexible model selection.
- Leverage Nemotron's Developer Asset Hub for training recipes, datasets, and reference examples to accelerate model development.
- Implement NeMo Anonymizer to detect and protect sensitive information in datasets using context-aware replacement.
- Utilize labs-molt for a scalable, agentic-first reinforcement learning framework compatible with HuggingFace.
- Integrate NeMo Gym for evaluating and improving AI agents through structured environments.

## Why it matters
NVIDIA-NeMo provides valuable tools for model routing and training, which can enhance the capabilities of NEXUS Prime's AI agents. These tools can help in creating more flexible and efficient agent workflows, especially in handling multiple LLM providers and improving model development processes.

## Proposed
**Integrate NVIDIA-NeMo tools into NEXUS Prime for model routing and training** — Implement NVIDIA-NeMo tools such as Switchyard for model routing, Nemotron for model development, and NeMo Anonymizer for data protection into NEXUS Prime to enhance the flexibility and efficiency of agent workflows.

## Links
- Session: [[S8]]
- Nodes: [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
