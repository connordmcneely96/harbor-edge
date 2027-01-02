# From request to done: the route each task takes

Lanes a task moves through and who checks it. Every step names who does it and what ends it.

## At the start

Who: the person or engine that hands the task out. Ends when the task has all three:

- a budget,
- a done-check,
- the files it may touch.

A task without all three doesn't start.

## Lanes

Who: the dispatcher. Ends when no two running tasks share a file.

Two tasks never share a file. When they must, one waits or a person splits the file.

## The check

Who: a checker that is not the builder. Ends with a pass or a fail against the done-check.

The check runs in a fresh conversation, with a different model, and sees only the result and the done-check.

## Retries

Who: the engine that built the task. Ends at a pass, or after two retries, when a person takes over.

Each retry says what is different this time.

## Which steps code checks now (`src/order-check.ts`, runway 188 part 2)

- **At the start:** when a `train` issue gets `ready`, code reads its goal, files it may touch, files it may not touch, proof and `Depends on:`. Something missing: one comment naming it, `ready` comes off, nothing is built. Add the part and the next half-hourly watch puts `ready` back (only on an issue this check took it from). An older order with none of the parts keeps working. An empty one is refused.
- **Lanes:** two running orders that want one file: the newer is told and both go on, because batches share `src/intake.ts` on purpose. Two orders that both make the same new file: the newer waits until the other is closed. A pull request that changes a file its order does not list gets one line; `setup.sh` and files listed "(new)" are fine. Nothing is blocked.
- **Retries:** two failed tries on one order with the same fault (read from the attempt log, `src/attempts.ts`) go to a person with both tries named, and `needs-human` is added.
- **GitHub unreadable:** the order is not started, the comment says "could not read", and it is tried again later. That is not "nothing found".
- **Not checked by code:** the budget, the checker being a different model, and what "different this time" says on a retry.

## What each source adds

Each source has its lines. Nothing from a claimed leak is presented as fact.

- **0xMortyx** (https://x.com/0xMortyx/status/2127815188522930181): a team of 6 agents that routes by complexity. Post read in full; video and article not fully opened. Three things taken: routing by complexity, Grok + Gemini, an architecture prompt.
- **Av1dlive** (https://x.com/Av1dlive/status/2126028017734738264): claims to show a Google swarm set-up. Post read in full; image and video not fully opened. Claimed leak, could not tell if real. Nothing new taken.
- **0xMovez, first** (https://x.com/0xMovez/status/2125996695171273186): a claimed Google PDF. Post read in full; image and PDF link not fully opened. Claimed leak, could not tell if real. Nothing new taken.
- **0xMovez, second** (https://x.com/0xMovez/status/2128495804059115935): a claimed Notion file. Post read in full; images and Notion link not fully opened. Claimed leak, could not tell if real. Nothing new taken.
- **sammy_capital** (https://x.com/sammy_capital/status/2127811199421292643): an Anthropic build method. Post read in full; the images are not text. Nothing new taken.

## Taken from

The five posts listed above. Claimed leaks are not treated as fact.
