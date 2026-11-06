---
type: source
title: "Integrate pi-google-services MCP Server for Google Services Management"
harbor_id: "url:https://pi.dev/packages/pi-google-services"
url: "https://pi.dev/packages/pi-google-services"
source: web
author: "pi.dev"
captured: 2026-11-05
status: approved
priority: P0
wsjf: 10.8
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
lane: engine
effort: M
access: team
read: page
data_class: team-note
repo: "connordmcneely96/Nexus-Prime-AI-OS"
issue: ""
pr: ""
spec: "[[specs/spec-2026-11-05-integrate-pi-google-services-mcp-server-for-google-services]]"
tags: [harbor/source, harbor/web, session/S6]
---

# Integrate pi-google-services MCP Server for Google Services Management

[https://pi.dev/packages/pi-google-services](https://pi.dev/packages/pi-google-services) · pi.dev

The pi-google-services package provides an MCP server for Pi that allows users to manage multiple Google services like Calendar, Gmail, Drive, and Sheets with a single login. It includes 36 tools, a CLI, and integrates with Pi's agent system, offering a streamlined way to interact with Google APIs through an AI agent.

## Takeaways
- Use the 'pi install' command to install the package and leverage its 36 tools for managing Google services from an AI agent.
- Leverage the OAuth2 PKCE flow for secure, local authentication without exposing sensitive credentials.
- Utilize the 'pi-google-services setup' command to configure the MCP server and enable direct API calls from the local machine.
- Implement the 'attachments' feature in email tools to reference both local and Google Drive files for rich message handling.
- Customize the OAuth client by using your own credentials.json file to avoid limitations of the shared client ID.

## Why it matters
This item is relevant for S6 as it enables managing Google services through an AI agent, which can be integrated into the NEXUS Prime agent system. It provides a secure and streamlined way to interact with Google APIs, which is essential for building a robust agent ecosystem.

## Proposed
**Integrate pi-google-services MCP Server for Google Services Management** — Integrate the pi-google-services MCP server into NEXUS Prime to allow agents to manage Google services like Calendar, Gmail, Drive, and Sheets. This includes setting up the MCP server, configuring OAuth2 PKCE flow, and enabling direct API calls from the local machine.

## Our note
> <

## Links
- Session: [[S6]]
- Nodes: [[NP-FABRIC-REGISTRY]] · [[NP-FABRIC-ADAPTER]] · [[NP-FABRIC-CONFORM]]
