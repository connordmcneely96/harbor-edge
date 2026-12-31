# Bake-off: ten old jobs, two set-ups (runway 43, part 2)

We choose tools by results on our own old jobs. This folder is the how-to. No script here starts an agent or spends money; a person runs the agents.

## Make the jobs

1. Export our merged pull requests to a JSON list. Each item: `number`, `request` (the order as written), `baseCommit` (the commit before), `mergeCommit`, `testFiles`, `checkCommand`. Leave out anything from a private Space or direct message.
2. `node scripts/bake-off-jobs.mjs --from prs.json --dry-run` shows what would be checked and calls nothing.
3. `node scripts/bake-off-jobs.mjs --from prs.json --out docs/bake-off/<run>` runs the new tests on the old code and on the fix, drops jobs that already pass on the old code or don't pass on the fix, prints what was left out and why, and writes ten jobs. The list is the same when made twice.

A new model or a new set-up gets a **new** results folder `docs/bake-off/<run>/`. Never overwrite an old one.

## Keep the answers out of reach

`<run>/agent/` holds what the agent may see: the order, the commit, the limits. `<run>/judge/` holds the tests, the real fix and the test command. Give the agent only a checkout of the old commit plus its `agent/` file. Never mount `judge/`, never fetch later commits (shallow clone at the old commit, no remote history), and run the judging from a separate machine or step after the agent has stopped.

## Same test for both sides

Both sides: same ten jobs, same words, same time limit, same machine size, same test run, same seed. Change one part at a time (model **or** set-up). Container size alone moved scores by 6 points or more, so the machine size is part of the record.

## Result file (one per model + set-up pair)

```json
{
  "model": "model-name",
  "setup": "setup-name",
  "cost": 4.2,
  "timeMs": 3600000,
  "config": { "jobsId": "<from config.json>", "timeLimitMs": 900000, "machine": "standard-2", "checkCommand": "npm test", "seed": 1 },
  "runs": {
    "pr-101": { "result": "pass", "cost": 0.4, "timeMs": 120000 },
    "pr-102": { "result": "fail", "failure": "tests failed", "cost": 0.5, "timeMs": 900000 },
    "pr-103": { "result": "crash" }
  }
}
```

- `result` is `pass`, `fail`, `crash` or `not run`. A crash is **no score**, not zero and not a fail.
- A run that names a different `model` or `setup` than the file is not counted.
- Leave `cost` out if you do not know it; do not write 0.

## Report

`node scripts/bake-off.mjs a.json b.json [--out report.md] [--dry-run]` prints: finished, cost for each job that passed, time, and how each failure happened. Fewer than ten jobs run on both sides gives no winner. Equal passes at equal cost say `tie`.
