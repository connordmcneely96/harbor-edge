# Start from bots that already work

Ten proven bot designs, sorted by use to a two-person software team.
Ask for three, build one, run it a week, then the next.

Source: https://x.com/milesdeutscher/status/2127517282616410348 (post read in full; the image is not text). It links to https://grokbotguide.dev, which was **not fully opened**. Everything below marked "claimed only" comes from the post and the guide's summary, not from a run we watched.

## Ten designs

### 1. Spec Writer
- What it does: writes a spec.
- Who made it: Grok Bot team (from the guide).
- Link: https://grokbotguide.dev (not fully opened)
- What it reads: the request.
- Where it writes: a spec file.
- How often: on request.
- Needs a yes for: nothing.
- Proof: claimed only.
- Measure after a week: specs finished, and times it asked for help.

### 2. Bug Reproducer
- What it does: shows a bug failing.
- Who made it: Grok Bot team.
- Link: https://grokbotguide.dev (not fully opened)
- What it reads: the bug report.
- Where it writes: a failing test.
- How often: on request.
- Needs a yes for: nothing.
- Proof: claimed only.
- Measure after a week: bugs turned into a failing test, and times it asked for help.

### 3. PR Producer
- What it does: opens a pull request.
- Who made it: Grok Bot team.
- Link: https://grokbotguide.dev (not fully opened)
- What it reads: the spec.
- Where it writes: a pull request.
- How often: on request.
- Needs a yes for: nothing.
- Proof: claimed only.
- Measure after a week: pull requests opened that passed checks, and times it asked for help.

### 4–10. Other designs from the guide
Details not in the source. Link: https://grokbotguide.dev (not fully opened). Do not build any of them until the guide has been opened and each one is written up here like the first three.

## Why these three first
They cover the path from request to checked pull request: spec, failing test, pull request.

## The rule
Ask for three, build one, run it a week, then the next.
After the week, look at how many tasks it finished and how many times it asked for help.
Leave out any bot that messages strangers, trades, or needs a password.

## Next step
Point your bot at the guide, ask which three to build first, then build only the first of those three and let it run a week.
