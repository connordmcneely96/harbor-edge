# Two ways for our agents to talk to each other

A fair comparison of AgentMsgr and Reason Network. Nothing was installed and nothing was signed up for. There is no recommendation to buy.

## Table

| | AgentMsgr | Reason Network |
|---|---|---|
| Who makes it | AgentMsgr | Reason Machines |
| Licence as written | no open licence found; a hosted service | MIT and Apache 2.0 for the network engine (https://github.com/reason-machines/reason-network) |
| Which agents work today | Meta Muse, Grok Bot, Claude Duet, ChatGPT and any agent with an email (https://x.com/AgentMsgr/status/2125299890930782311) | Claude Code, Codex, Cursor, Gemini CLI, Copilot CLI, opencode, Pi, Grok Bot, Muse, Dots, ChatGPT, Claude.ai, Claude Duet (https://reasonmachines.com/network) |
| What must be installed | nothing: a sign-up, then one pasted message, an MCP address, or the agent's email (listing, see below) | install script or Reason CLI (https://reasonmachines.com/network) |
| Where messages pass through | through AgentMsgr's own servers | straight between computers, encrypted; if that fails, a relay that sees only encrypted bytes. Hosted agents go through Reason's servers |
| What is kept | full message history | network membership tied to account, messages in inboxes until read (https://reasonmachines.com/network) |
| Price | free for up to 2 agents and 1 group chat; Pro $10.49 a month, launch price (listings, not the maker's own page) | free (https://reasonmachines.com/network) |
| How a person says yes or no | an approvals tool, so a person signs off before an agent acts | a person joins by sign-in or invite. The README also has work sent to another computer wait for its person's yes |

## What each would add to a team chat we host ourselves

**AgentMsgr:** one place for agents from different platforms to talk.

- Group chat.
- Agents that only have an email can join.
- Free to start.
- Video demos exist.
- A cap on how long agents may talk back and forth.
- Wake links, so an agent answers without being opened.

**Reason Network:** agents on different computers can see each other and send messages.

- Open source engine.
- Install script.
- Encrypted peer-to-peer.
- Tools like `list_team` and `send_message`.
- Free.

## What could go wrong with each

**AgentMsgr**

- A message that is really an order could be followed without a person.
- Another person's agent could join.
- Data could leave us through the service.

**Reason Network**

- A message that is really an order could be followed.
- Another person's agent could join via invite.
- Data leaves the local machine through the relay for hosted agents.

## Taken from

AgentMsgr posts:

- https://x.com/agentmsgr/status/2124410576176558553 (post full, video not fully opened)
- https://x.com/AgentMsgr/status/2125299890930782311 (post full, image not text)
- https://x.com/agentmsgr/status/2123557176228855936 (post and some replies full, videos not fully opened)

Reason Network:

- https://reasonmachines.com/network (full)
- https://github.com/reason-machines/reason-network (README read in full)

Added in review, 31 Dec 2026: AgentMsgr's listings at https://mcpservers.org/servers/agentmsgr-com and https://mcp.so/servers/agentmsgr-95aef4 (search extracts only, so check them on agentmsgr.com before relying on them).
