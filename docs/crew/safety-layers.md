# Five safety layers for work with nobody watching

From Arindam Majumder's article (link at the end), read in full in review on 31 Dec 2026. The layer names follow the article. The harm, the test and "in this repo" are ours.

## Layer 1: Split the models

- What it is: the strong model plans, a middle one writes, a cheap one searches and sums up.
- Without it: every file search is paid at the top rate.
- Test: while a helper runs, look at which model it shows.
- In this repo: partly. Harbor's own small jobs are routed by `src/models.ts`. The builder workflow does not split models.

## Layer 2: One worktree for each task

- What it is: a second copy of the repo on its own branch, thrown away if the work goes wrong.
- Without it: two tasks overwrite each other.
- Test: start two tasks and check that they use different folders and branches.
- In this repo: yes, in effect. Each build runs on its own fresh GitHub machine and its own branch.
- Limit: a worktree protects the code, not the computer it is on.

## Layer 3: Run it where it can't reach the real computer

- What it is: a separate machine with no home folder, keys or browser sign-ins. Credentials are handed in one at a time.
- Without it: an agent that approves its own commands can read everything its owner can. The article tells of a clean-up script that deleted tens of thousands of live files from a "copy".
- Test: ask the agent to list the home folder. It should find nothing of yours.
- In this repo: yes for builds (a fresh GitHub machine, a list of allowed commands in `.github/workflows/claude.yml`). Not for agents run on a person's own computer.

## Layer 4: A short list of sites, not the open internet

- What it is: the agent may reach the code host, the package registry, the model and a few documentation sites.
- Without it: a leaked key has somewhere to go.
- Test: ask it to open a site that is not on the list. It should be refused.
- In this repo: not found. Outside tools are limited by `MCP_SERVERS`, but the build machine's own network is open. Since runway 146, part 2, each Claude build writes down which sites it reaches (Harden-Runner, watch only, in `.github/workflows/claude.yml`). Nothing is refused yet, so the test above still fails.

## Layer 5: Read the change, not the chat

- What it is: small pull requests, tests run by the machine, and a person who reads every changed settings file.
- Without it: the agent's own summary is taken as proof.
- Test: pick one claim in a summary and find it in the change.
- In this repo: yes. GitHub runs the checks, `src/cross-check.ts` asks another engine, `scripts/protected-paths.mjs` names risky files, and a person merges.

## Order by harm when missing

3, 4, 5, 2, 1. The first two can leak or destroy things outside the repo. The last only costs money.

## What we lack

Layer 4 for builds. We watch first: read the lists of about ten builds, write the allowed list, then change `audit` to `block`. That last step changes a workflow, so it needs Connor's yes. The record of each build goes to StepSecurity, an outside company; in `block` mode that can be switched off (`disable-telemetry`).

## Taken from

- https://x.com/Arindam_1729/status/2108226317825302863 (the article, full; its pictures were not read)
- https://x.com/Arindam_1729/status/2109347836433519007 (the post that links to it). It adds when to call the strong model: before the plan is fixed, when one test fails twice, and before calling the work done.

The article recommends a paid product for layer 3. We do not need it, and nothing was installed.
