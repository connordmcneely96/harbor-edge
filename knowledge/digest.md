# Knowledge digest

Prioritized extraction from `knowledge/inbox/`. Mark a row ✅ in **Pick** to promote it into the current sprint.

| Pick | Insight | Source file | Why it matters for the MVP | Proposed sprint item | Pri | Owner |
|---|---|---|---|---|---|---|
| | Cloudflare Agents SDK Integration | [2026-11-01-intake.md](inbox/2026-11-01-intake.md) | The Cloudflare Agents SDK provides a foundation for building and managing AI agents, which is critical for implementing the Foreman (agent-to-agent handoffs) in the H1 step 5. This integration will enhance the agent orchestration capabilities of NEXUS Prime. | S6: Integrate Cloudflare Agents SDK for Agent Orchestration | P0 | Engine |
| | Add version route to harbor-edge | [2026-11-01-intake.md](inbox/2026-11-01-intake.md) | This adds a simple way to check the deployed version of the harbor-edge router from a mobile device, which is useful for verifying deployments and debugging issues on the go. | S6: Implement /_edge/version route in harbor-edge | P0 | Engine |
| | Add Node.js test runner for chat command parsing | [2026-11-01-intake.md](inbox/2026-11-01-intake.md) | This adds unit testing capabilities for the chat command parsing logic in the agent, which is essential for ensuring reliability and correctness of command handling. It aligns with the current MVP focus on building robust agent behavior and testability. | S6: Implement Node.js test runner for chat command parsing | P0 | Engine |
| | Normalize URLs in intake to avoid duplicates | [2026-11-01-intake.md](inbox/2026-11-01-intake.md) | This is critical for the CURRENT MVP session as it ensures consistent handling of URLs, which is essential for managing intake links and preventing duplicates. It directly supports the goal of organizing and processing links efficiently. | S6: Implement URL normalization for intake links | P0 | Engine |
