---
type: source
title: "Adopt rea-video as an agent skill for video reverse-engineering"
harbor_id: "url:https://github.com/juneyaooo/rea-video"
url: "https://github.com/juneyaooo/rea-video"
source: web
author: "github.com"
captured: 2026-11-08
status: building
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-SKILLS]]"]
lane: engine
effort: M
access: team
read: page
data_class: public-source
repo: "connordmcneely96/Nexus-Prime-AI-OS"
issue: "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/issues/91"
pr: ""
spec: "[[specs/spec-2026-11-08-adopt-rea-video-as-an-agent-skill-for-video-reverse-engineer]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Adopt rea-video as an agent skill for video reverse-engineering

[https://github.com/juneyaooo/rea-video](https://github.com/juneyaooo/rea-video) · github.com

The rea-video repository provides tools and methods to reverse-engineer videos shot by shot, determining whether each segment is filmed, AI-generated, or coded, and offering a plan to remake the video. It includes a CLI tool, analysis of video elements, and integration with AI models for more accurate breakdowns.

## Takeaways
- Use the CLI tool with ffmpeg and Python to break down videos into shot-level analysis.
- Leverage AI models like Gemini or Doubao for more accurate detection of AI-generated content in recompressed videos.
- Integrate with agents like Claude Code or Codex to automate the reverse-engineering workflow.
- Utilize the 'capsule-cinema' tool to generate AI shots and reassemble them on the original timeline.
- Follow the 'skills' structure to vendor and adopt agent skills without wrapping them in adapters or registries.

## Why it matters
This skill allows agents to analyze and break down videos into shot-level components, determining if each segment is filmed, AI-generated, or coded. This is relevant for the current MVP session as it enhances the capability to process and understand video content, which can be used in various applications such as content creation, analysis, and automation.

## Proposed
**Adopt rea-video as an agent skill for video reverse-engineering** — Adopt the rea-video repository as an agent skill by vendoring the SKILL.md folders at a pinned commit, keeping the license. This will allow agents to analyze and break down videos into shot-level components, determining if each segment is filmed, AI-generated, or coded.

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-SKILLS]]
