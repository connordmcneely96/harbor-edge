# Hand-over file and the two-try stop

A page an agent leaves so the next one can go on. Stop after two tries at the same fault.

## The form

- **Goal:** one sentence of what the job is.
- **What is done:** each item with a link.
- **What is not done:** the open items.
- **What was tried and failed:** one line each.
- **The next step:** one clear action.
- **What it needs from a person:** yes or no, and what to decide.
- **The time:** when this file was written.

Harbor fills it from its own record in code (`src/handover.ts`, no model): the issue comment starts with `<!-- harbor-handover -->`, and `@LLD Agent hand over #<issue>` shows it.

## Filled example (made up)

- **Goal:** add a login button to the small web app.
- **What is done:** button sketch (link: /sketch.png), test plan (link: /tests.md).
- **What is not done:** the button code.
- **What was tried and failed:** tried copying an old button. It used a library that is gone.
- **The next step:** write the button with the current form library.
- **What it needs from a person:** yes, confirm the button text.
- **The time:** 2026-12-31 17:00.

### Run log

2026-12-31 16:00 - tried old button copy - library missing - proves the old way is broken.

## The stop rule

Two tries at the same fault, then stop, write it down and hand over.

A third try needs a new idea, named.

Same fault means the same error message or the same missing file.

## What may never be in it

- Keys.
- Private messages.
- "Done" without a link.

## Taken from

https://x.com/Greshamtrade/status/2113769453007827036 - ready-made handoffs and separate verifiers; keep context smaller and contain retries.

## Check

- A new agent can say the next step after reading only the example.
- Every "done" line has a link.
- The rule says what counts as the same fault.
