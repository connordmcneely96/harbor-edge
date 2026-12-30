# Shared limits: who may spend them, in what order, and what to do at a limit

One page for every agent (runway 108, #302). Every number here comes from `AGENTS.md`. A number that `AGENTS.md` does not give is written as **not on record**.

## The four build slots

- **What they are:** the sprint train has `DISPATCH_CAP` build slots in total, default **4**. Per engine, `DISPATCH_ENGINE_CAPS` defaults to `grok=2,gemini=2`.
- **Who spends them:** the dispatcher (`.github/workflows/dispatch.yml`, `scripts/dispatch.mjs`, plain code, no model). It runs on a merged PR, a new `ready` label, a closed issue, and twice an hour. No agent takes a slot for itself.
- **In what order:** if a slot is free, it starts the lowest-numbered issue labelled `ready` whose `Depends on: #…` issues are all closed as completed, and labels it `building`. Only a person adds `ready`.
- **When a slot frees:** a merge closes the issue and frees the slot. Two failed Claude builds send the issue to `needs-human`, out of the queue.
- **When all slots are taken:** the issue stays `ready` and waits for the next dispatcher run. An agent does not start it by hand, does not relabel it, and does not open a second issue for it.
- **Hand-offs:** `engine:grok` and `engine:gemini` get a hand-off note and return one patch through Harbor. A Grok or Gemini hand-off with no patch after `DISPATCH_FALLBACK_HOURS` (default **6**, `0` = never) moves to the Claude builder once.
- **Kill switch:** repository variable `DISPATCH=off`.
- **Lane caps (builds approved from a card, not on the train):** at most `MAX_OPEN_PER_LANE` open intake issues per lane (`lane:ui` / `lane:engine`). More ✅ cards wait as `queued` and dispatch when a PR merges or an issue closes. The value of `MAX_OPEN_PER_LANE` is not on record in `AGENTS.md`. `INTAKE_DAILY_CAP` limits items analyzed per run; its value is not on record in `AGENTS.md`.

## The shared GitHub limit

- **Size of the shared GitHub limit:** not on record in `AGENTS.md`.
- **Who may spend it, and in what order:** not on record in `AGENTS.md`.
- **What an agent does when it is reached:** not on record in `AGENTS.md`. Until it is written down, an agent stops, says in the task's thread that the limit was reached, and does not retry in a loop.

## Other shared limits named in AGENTS.md

- **Loop cap:** engines claim tasks under loop cap **4** (15 Dec ruling), with a time lease that frees itself when stale. The round stops at the pull request.
- **Model spend:** weekly caps per agent (`AGENT_WEEKLY_USD`). A gateway spend limit (HTTP 429) or a used-up cap stops the agent cleanly and says so. The cap amounts are not on record in `AGENTS.md`.

## Hand-overs whose holder goes silent (runway 108)

A taken hand-over whose holder shows no sign of life for **6 hours** is offered again, marked "taken before by <agent>, no word since <time>". Any clock call by the holder counts as a sign of life. The first agent to take it again gets it. A task waiting for a person is never freed.

## Always

No agent merges, deploys, spends, signs in anywhere or touches a secret. A person merges and deploys.
