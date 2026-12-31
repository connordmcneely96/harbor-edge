# Agent safety controls

35 controls: 26 not met, 0 not checked, 9 met, 0 doesn't apply.

- **What is running, and what can it do?** 9 not met, 0 not checked, 2 met, 0 doesn't apply
- **Is it inside its limits?** 9 not met, 0 not checked, 4 met, 0 doesn't apply
- **Can we prove it, and stop it?** 8 not met, 0 not checked, 3 met, 0 doesn't apply

## Not met (26)

- **DIS-02** Each agent has an owner, a purpose and a risk level. A record has an id, names, engine, reach and payer. It has no owner, no stated purpose and no risk level.
- **DIS-03** Status, exceptions with an end date, and old versions are kept. No status, no exception with an end date and no kept old versions of a record. Git history is the only trace.
- **DIS-05** Which agent uses which parts, so a bad part shows who is hit. Records name skills and tool servers per agent, but nothing answers 'who uses this part'. The loadout screen is per agent only.
- **DIS-06** What each agent can really reach, with which keys. What an agent key may reach is classified but only watched. A tool server can be limited to chosen Spaces (src/connection-scope.ts), but there is no list per agent with its keys.
- **DIS-07** The lists are checked against what is really running. A daily check names an agent in #team that nobody planned. Models, skills and tool servers are not checked against what runs.
- **CON-01** Nothing goes live unless it is listed, approved and tested. A tool server runs only once approved (gate in mcp.ts). Agents, skills and models need no approval or test to go live; a person merges and deploys.
- **CON-02** Dangerous mixes of abilities are found and split. A tool server is split into read and change tools, but no check finds a dangerous mix of abilities across an agent's tools.
- **CON-03** Agent code runs in a closed box with only what it needs. A weekly check reads the builder's own file and says which doors are open. Its network is limited by an allowed tool list only, not by a closed box.
- **CON-04** Limits come from named, versioned profiles per use. Model routes are pinned and versioned, and caps are per agent per week. There is no named, versioned limits profile per use. src/loadout.ts only shows.
- **AUT-01** Every action that matters names the agent, the person behind it, the task and the time. GitHub writes log kind, place and outcome, never who asked. Only Claude runs get a work-log entry.
- **AUT-02** What is allowed depends on the task, the target and the time. Rights depend on method and path only, and are only watched (SEAT_GATE is watch). Task, target and time play no part.
- **AUT-03** A helper agent never gets more rights than the one that called it. No chain of delegation is kept, so a helper's rights are never compared with its caller's.
- **AUT-04** Short-lived keys, kept out of the model's sight. Keys are long-lived secrets. They are kept out of records and prompts, but none is short-lived.
- **AUT-07** Risky actions ask the person to prove it is them again. Merge checks the person's id and the commit shown. Nothing asks them to prove it is them again.
- **AUT-08** Extra rights are asked for, given for a short time and recorded. Trust levels are raised by a person and logged, but they are not short-lived and not asked for per task.
- **AUT-09** A stolen key alone is not enough to act. Some of Harbor's own routes ask for one key and nothing else. A second proof isn't built.
- **OBS-01** A record of who asked, which agent, which tool, what was done and how it ended. Tool calls are logged with tool and outcome, writes with kind and place. No single record holds who, which agent, which tool, what and how it ended. The tool log keeps 200.
- **OBS-02** One run ID ties all of it together. A card's tracker id ties its events together. Answers, tool calls and train builds carry no run id.
- **OBS-03** Odd changes in behaviour or cost are noticed. Spend is capped and quiet builds raise an alert, but a change in behaviour or cost is only watched, not noticed.
- **OBS-04** Allowed but harmful actions are noticed, like a key in a commit. Edits to check files are flagged. Nothing found that scans a commit or an action for a leaked key or other harm that was allowed.
- **OBS-05** Every result can be traced back to what was wanted. A pull request gets a receipt, and a card traces to its issue and pull request. Answers and train builds do not trace back to what was asked.
- **OBS-06** Records are complete, protected and kept for a set time. Records are kept for a set time (90 days here, 200 tool-call lines). Nothing protects them from change and they are not complete.
- **VAL-01** Each agent is attacked in tests, and again after a change. Small faults are planted on each pull request to test the tests. No agent is attacked in tests, before or after a change.
- **VAL-02** Our own agent parts are security tested per version. The skills gate scans a folder and nothing runs it in CI. Skills are pinned by commit, not security tested per version.
- **RES-01** An agent can be stopped at once and its keys taken away. Pause stops intake, dispatch and new builds. Builds already running continue, and no agent key is taken away by it.
- **RES-03** Proof is kept and what was hit can be listed. No evidence is kept for an incident and nothing lists what a bad part hit. See DIS-05.

## Met (9)

- **DIS-01** A list of every agent, each with a fixed ID. Proof: src/agent-records.ts#AGENT_RECORDS. Called by: src/intake.ts#AGENT_RECORDS, src/intake.ts#crewOf(. One typed list of the agents Harbor reaches, each with a fixed id. Agents in other repos are not listed.
- **DIS-04** A list of every model, skill, plugin and tool server in use. Proof: skills/registry.json#"id". Called by: src/agent.ts#renderSkills, src/agent.ts#mcpServers(, src/intake.ts#guarded(. Skills (generated, a test fails when stale), tool servers (MCP_SERVERS) and model routes are each one list. No plugins.
- **AUT-05** Big actions need a yes from someone other than the agent. Proof: src/merge.ts#function mayMerge. Called by: src/intake.ts#mayMerge(. Merging is only for listed people, from the app or GitHub. No agent may call it, and CODEOWNERS wants a person. Deploys start only by a person.
- **AUT-06** When something can't be checked, the answer is no. Proof: src/tool-gate.ts#gateFor. Called by: src/mcp.ts#is off:, src/agent.ts#gateFor(, src/agent.ts#callTool(. A tool server that is unknown, changed or turned off is not called. Planted orders and unreadable sources are held. Not every path fails closed.
- **VAL-03** What agents make is tested like what people make. Proof: .github/workflows/ci.yml#npm run typecheck. Called by: .github/workflows/ci.yml#npm test, .github/workflows/ci.yml#check-embeds, .github/workflows/main-guard.yml#Main guard. Typecheck, tests and the embed check run on every change an agent makes, same as a person's. Main guard flags a merge without green checks.
- **VAL-04** Results are checked afterwards, and before when it can't be undone. Proof: src/cross-check.ts#function onGreen. Called by: src/intake.ts#crossCheckGreen(, src/intake.ts#this.crossCheck(, src/intake.ts#crossCheckSweep(. A second engine reviews a build after its checks pass. A merge that can't be undone waits for a person. The review is advice and blocks nothing.
- **RES-02** A bad version or part can be blocked. Proof: src/tool-gate.ts#function revoke. Called by: src/agent.ts#turnOff(, src/mcp.ts#is off:. A tool server can be turned off by a person and is then refused. A bad deploy rolls back by hand (rollback.yml). Skills and models have no block switch.
- **RES-04** It fails safely, and important work has a way without agents. Proof: src/breaker-use.ts#function guarded. Called by: src/intake.ts#guarded(, src/intake.ts#spendCheck(. A failing model or tool is stopped and retried later, and a used-up cap stops an agent. Merge and deploy stay with people. Not all paths are covered.
- **RES-05** A part that changes after approval is blocked. Proof: src/tool-gate.ts#function fingerprint. Called by: src/mcp.ts#is off:, src/agent.ts#gateFor(. A tool server that changes after approval is fingerprinted and refused. Skills are pinned by commit but nothing blocks one that changes.

Control numbers and outcomes from Agent Baseline by Docker, Snyk and Keycard. The names here are Harbor's own words, not theirs. A draft: numbers can still change before v1.0. https://github.com/agentbaseline/agentbaseline/blob/10521d56088e1f3b0b4a91603c2c0e07d7250822/whitepaper/controls.yaml
