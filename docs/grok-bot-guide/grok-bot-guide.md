# Grok Bot 5-step guide: summary

> First added at the repo root as `grok-bot-guide.md` to match issue #26's criterion, where "grov" was a typo for "Grok". Moved here and renamed in the repo tidy (637M).

| | |
|---|---|
| Source | [codila (@0xCodila): *Grok Bot Agents: Build 24/7 AI Agent Graph That Automate Your Life (The Ultimate 5-Step Guide)*](https://x.com/0xcodila/status/2090130749768786050) |
| Harbor ID | `x:2090130749768786050` |
| Library note | `knowledge/sources/2026-11-01-research-and-document-the-5-step-guide-for-building-an-ai-ag.md` |
| Spec | `knowledge/specs/spec-2026-11-01-research-and-document-the-5-step-guide-for-building-an-ai-ag.md` |
| Related Nexus nodes | `NP-CORE-ORCH`, `NP-FABRIC-REGISTRY`, `NP-FACTORY-DOD`, `NP-FACTORY-DOD-LOCK` (they live in Nexus-Prime-AI-OS, not here) |

**How this summary was made.** The builder run couldn't fetch the article: network tools weren't allowed in that run. So this summary uses the intake card (library note), which Gemini drafted from the article's full text. Everything under "What the guide says" restates that card. Everything under "Reading notes" is our own interpretation. Neither part is a quote from the article. To confirm the details, read the article (see "Remains" in the PR).

---

## The idea in one paragraph

Build a **24/7 agent graph**: one coordinating agent and a small team of specialists, connected to real tools, that runs a recurring job without someone watching it. The guide's main point is that reliability comes from **structure, not from the model**. You need a mission that can be measured, a single coordinator, explicit handoffs between agents, workflows taught by example (including failures), and proof that it works before you schedule it.

## The five steps

### Step 1: Define the mission

**What the guide says:** Start with a mission that has a **clear outcome and measurable success criteria**, so agents can reliably tell whether they are done.

**Reading notes**
- A mission is a contract, not a prompt. It says what "done" looks like and how to check it.
- Measurable means a person or a script can verify it without asking the agent. "Draft a post" is not measurable. "A post under 280 characters with one link, saved to drafts" is.
- Missions also need stop conditions. Without them a 24/7 graph can't tell "finished" from "stuck".

### Step 2: Start with a Chief agent

**What the guide says:** Build a **Chief agent first**, to coordinate and manage the workflow, **before** building specialist agents.

**Reading notes**
- The Chief owns the mission, splits it into tasks, sends each task to a specialist and decides when the mission is complete.
- Building the Chief first means the coordination layer (routing, state, handoffs, stopping) is tested before any specialists exist. Specialists can then be added one at a time.
- One coordinator gives one place to look when something goes wrong, and one place to apply limits.

### Step 3: Build the team of specialists

**What the guide says:** Add **specialist agents**, each with a narrow role. Agents pass work along in a **structured handoff format** with four fields:

| Field | Meaning |
|---|---|
| **Objective** | What this step was meant to achieve |
| **Artifact** | What it produced (file, draft, PR, record) |
| **Evidence** | Proof the artifact meets the objective (test output, link, check result) |
| **Next action** | What the next agent (or person) should do |

The guide also says to **teach workflows by demonstrating both ideal and problematic scenarios**: show agents what good looks like and what failure looks like, so the automation holds up when inputs are messy.

**Reading notes**
- The handoff format is what makes a graph out of separate agents. Each edge carries a typed payload, not free-form chat.
- Evidence is the key field. It lets the Chief accept or reject work without redoing it.
- "Problematic scenarios" are negative examples: bad input, a missing tool, ambiguous instructions. Each comes with the expected behavior (stop, ask, retry).

### Step 4: Connect the tools

**What the guide says:** Connect the agents to the tools they need so they can act on real systems, not only produce text.

**Reading notes**
- Give each specialist only the tools its role needs (least privilege).
- Tool calls should produce artifacts and evidence that fit the handoff format.

### Step 5: Test, then schedule

**What the guide says:** Run a **three-run proof**. Run the whole graph three times, then refine it, before **scheduling it** to run regularly. Keep improving it after it is live.

**Reading notes**
- One success can be luck. Three runs show whether the graph is repeatable and expose the failures that only happen sometimes.
- Scheduling comes last. A graph on a cron job that hasn't passed its proof runs its bugs automatically.
- After scheduling, the same handoff evidence becomes the monitoring signal.

---

## Takeaways (from the library note)

1. Define missions with clear outcomes and measurable criteria.
2. Start with a Chief agent before building specialists.
3. Use a structured handoff: objective, artifact, evidence, next action.
4. Teach workflows with both ideal and problematic scenarios.
5. Run a three-run proof before scheduling.

See `nexus-prime-comparison.md` for how this maps onto what NEXUS Prime / Harbor already does, and `adaptation-recommendations.md` for what to adopt.
