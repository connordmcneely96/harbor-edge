# The hand-off brief: seven fields and firm limits

An agent that gets a task sees the brief and nothing else. It does not see the chat before it. So the brief must be complete.

## Seven fields

1. **Brief for:** which agent.
2. **Role:** lead, builder, tester or writer.
3. **Goal:** the outcome in one sentence.
4. **Context:** files, decisions already made, a link to the spec.
5. **Done when:** a check that passes or fails.
6. **Do not:** files to leave alone, commands never to run.
7. **Return:** exactly what to report back.

These are the article's own fields, in its order.

## Limits

- At most three review rounds.
- At most four hand-offs between agents without a person.
- The tester is from another maker and only reports. It never fixes.
- The agent that hands out work never merges and never deploys.

## What happens at each limit

- **Three rounds:** ask, "Three reviews did not settle it. Which way do you want it to go?" Show the last reports.
- **Four hand-offs:** ask, "Four agents have passed this on. Should it go on, and with whom?" Show the chain.
- **No other maker free:** say so. Do not let the builder's own maker count as the second view.

## Filled example (made up)

- Brief for: the builder.
- Role: builder.
- Goal: the upload page refuses more than 60 files a minute from one person.
- Context: the spec, part 2. Use the counter we already have.
- Done when: the upload tests pass, with a new test for the refusal.
- Do not: touch the phone screens, add a package, run a migration.
- Return: files changed, the test output, anything you were unsure of.

## Bad example

- Goal: make the app better. (No finish line.)
- Done when: it works. (Nothing to run.)
- Do not: empty. (Nothing is protected.)

## In this repo

`src/cross-check.ts` already stops at a set number of rounds and asks another engine. The four hand-off limit is not built yet.

## Taken from

https://x.com/0xCodez/status/2124586834072330269, the article behind the post, parts 1 to 3 read in full in review on 31 Dec 2026. Later parts and its pictures were not read. The questions at each limit, both examples and the third case are ours.
