# Five safety layers for work with nobody watching

The five layers in plain words.

The source describes model routing and isolation. The exact five layer names are not in the source; these names are ours.

Source: https://x.com/Arindam_1729/status/2109347836433519007 (post and thread read in full; the video and linked article were not fully opened). Summary of the source: Opus reviews, Sonnet builds, Haiku swarms; isolated subagents keep search results out of main context; checkpoints for Opus.

## Layer 1: Separate conversations for build and check

- What it stops: a builder checking its own work.
- Example without it: the builder says the test passes when it does not.
- Test: open a new conversation, give only the result and the done check, ask if it passes.
- In this repo: not found.

## Layer 2: Model routing by task

- What it stops: using the strongest model for simple search.
- Example without it: high cost for reading files.
- Test: count tokens used for a search task on a cheap model versus a strong one.
- In this repo: not found for build agents. (Harbor's own jobs are routed by `src/models.ts`; that is a different thing.)

## Layer 3: Isolated subagents

- What it stops: search results filling the main context.
- Example without it: the main agent forgets the goal.
- Test: run a search in a subagent and check the main context size.
- In this repo: not found.

## Layer 4: Checkpoints for the strong model

- What it stops: the strong model being called for every small step.
- Example without it: the strong model is used for file listing.
- Test: run a plan lock with the strong model and a file scan with a cheap one.
- In this repo: not found.

## Layer 5: Worktree isolation

- What it stops: two tasks changing the same files.
- Example without it: one task overwrites another's changes.
- Test: start two tasks and check they use different folders.
- In this repo: not found.

## Order by harm when missing

1 first (self-check hides faults), then 5 (lost work), then 3 (lost context), then 2 and 4 (cost).
