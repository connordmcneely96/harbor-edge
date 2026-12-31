# Rounds log

A long job keeps a log of rounds, so any agent can carry on where the last one stopped. One file, new rounds added at the bottom, old rounds never rewritten. Never put anything from a private Space or a direct message in it: the file is shared.

```
node scripts/rounds.mjs start  rounds.md
node scripts/rounds.mjs brief  rounds.md          # at most 14 lines: open notes first, in the person's words
node scripts/rounds.mjs add    rounds.md --expect 1 < round.json
node scripts/rounds.mjs best   rounds.md          # best round by blind checkers, never the builder's own score
node scripts/rounds.mjs close-note rounds.md "make it blue" --proof "screenshot in PR"
```

`--expect N` is the number of rounds you saw in `brief`. If someone added since, the command stops with "Stale" (exit 5): run `brief` again, then add. A leftover `rounds.md.lock` also gives exit 5.

Exit codes: 0 ok, 2 could not read (a damaged log is never touched), 3 not on record (no file), 4 nothing found (empty log, or a note not on it), 5 stale, 6 not enough checkers, 64 bad use.

## Example round
```json
{
  "workedOn": "Search page layout",
  "why": "Person said it felt cramped",
  "changed": ["src/search.ts"],
  "commit": "abc1234",
  "checkerScores": [72, 75],
  "correction": { "raw": 73.5, "estimate": 80 },
  "decisions": ["Kept the old icon set: asking would have stopped the round"],
  "notChecked": ["Phone width"],
  "next": "Check phone width",
  "feedback": [{ "text": "Make the buttons bigger" }]
}
```
`correction` keeps our raw score and the person's own estimate side by side (`corrected` defaults to the estimate). A missing number stays "not on record", never 0. The time is read once by the command, not by the module.
