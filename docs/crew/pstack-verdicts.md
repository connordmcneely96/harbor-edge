# pstack: eight skills read before anyone uses them

Runway 287, part 1. Read 1 January 2027 by Claude: the eight main files in full, and the one script. **Nothing is installed, and none of it was run.**

Source: [pstack-claude](https://github.com/michael-denyer/pstack-claude) at `8f21b64b98fdeb0b509e38040bd6159676451b9d` (31 December 2026), folder `plugins/pstack/skills/`. MIT, (c) 2026 Lauren Tan, who wrote pstack, and (c) 2026 Michael Denyer, who moved it to other tools. Keep both names if any of it is brought in.

`scripts/skills-gate.mjs` found nothing in six. In `create-verification-skill` it marked the word `curl` in a list of ways to drive an app. No command is run. In `show-me-your-work` it marked the script and a path in the home folder.

| # | Skill | Starts by itself? | Needs other parts? | Verdict |
|---|---|---|---|---|
| 1 | create-verification-skill | mostly on request | no | **Keep** |
| 2 | maintain-verification-skill | on request | no | **Keep** |
| 3 | correct | on request | no | **Keep** |
| 4 | ketchup | on request | voice only, `bro` | **Keep** |
| 5 | blast-radius | yes, on "what could this break" | optional: `arena`, `unslop` | **Keep**, after a comparison |
| 6 | interrogate | yes, on "stress test this" | **yes**: `arena`, `in-your-own-words` | **Uncertain** |
| 7 | how | yes, on any "how does X work" | no | **Keep**, after a comparison |
| 8 | show-me-your-work | on request and for long runs | **yes**: a script from `reflect` | **Remove a part** |

## Why, with the line

Lines are counted from the top of each skill's `SKILL.md`.

1. **create-verification-skill.** Asks the repo, not the person, how to launch, check, drive, prove and clean up, then runs its own result once before handing it over. Two things for us: it writes into `.claude/skills/verify/`, and `.claude/` here changes only by hand with Connor's yes. And a skill with that name takes the place of Claude Code's own `/verify`. We already have most of what it would build: `scripts/look.mjs` and `scripts/night-check.mjs`. The missing piece is its **feature map**: one page for each screen, saying how a person gets there, how to drive it, and what usually misleads.
2. **maintain-verification-skill.** Edits only the verification folder, never the product. One pull request at most. It uses one helper for each feature, so 13 screens means 13 helpers: give it a budget.
3. **correct.** Short and complete. A mistake counts after the second time; change the design first, then types, then a check whose error names the fix, and words last. Fits 283. Nothing to remove. Its "fix now, one commit each" still ends in one pull request that a person merges.
4. **ketchup.** Reads only. Under 100 words on what happened, then each call that waits, with a pick, the evidence and the risk. It is for one chat; our 286 does the same across Harbor. It says to use `bro`'s voice, which is not in the eight. The sentence after it says what that means, so nothing breaks.
5. **blast-radius.** Its best rule: find the one fact that makes the change safe, and prove it by running code, because a good write-up proves nothing. Good for high-risk pull requests (282). It can start by itself, so compare first.
6. **interrogate.** Can't work alone: its steps are in `arena`, which we have not read. It also starts four reviewers on four models for one question, which uses a lot of the plan. Read `arena` first, then decide.
7. **how.** Safe and small. It starts a helper for every "how does X work", which costs more than an answer. Compare first.
8. **show-me-your-work.** Keep the log: one row for each decision, with why, evidence and result, and only ever added to. Take out the check at the end that reads the chat's own transcript from the home folder: it needs a script from a skill we don't have, and that folder holds other private chats. Its `log.sh` also adds a line to git's local ignore list, which is harmless.

## Left out on purpose
Anything that lands work by itself: the `babysit`, `shipping` and `autopilot` playbooks. Here a person merges. "Never block on the human" is for steps that can be undone, never for merging, deploying, money or keys.

## Next, part 2
1. Compare one real job with and without, for each: `scripts/skill-eval.mjs` judges the saved results.
2. A person says yes by name to the ones that helped. They are copied unchanged at the commit above, with the licence, into the list and the fingerprints (178).
3. Use number 1's method for Harbor's feature map (72).

## Not checked
- The original by Lauren Tan was not compared line by line with this copy. The copy's own notice says which commit each part came from.
- Nothing was run, so "keep" says it is safe and complete, not that it helps.
