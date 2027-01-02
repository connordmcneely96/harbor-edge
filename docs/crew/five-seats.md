# Five seats, and "no source, send it back"

Five seats. A claim with no source goes back.

## Seat 1: Spec writer

One job: write the spec from the request.

- Gets: the request.
- Hands over: the spec with sources.
- Hands to: Builder.
- Never: writes code.

## Seat 2: Builder

One job: write the code from the spec.

- Gets: the spec.
- Hands over: the pull request.
- Hands to: Checker.
- Never: checks its own work.

## Seat 3: Checker

One job: check the pull request in a new conversation.

- Gets: the pull request and the done check.
- Hands over: the report.
- Hands to: Manager, or back to Builder.
- Never: builds.

## Seat 4: Manager

One job: route work and check reports.

- Gets: the checker's report.
- Hands over: the daily summary.
- Hands to: person.
- Never: does the work itself.

## Seat 5: Person

One job: approve money, sending, publishing, merging and deploying.

- Gets: the summary and the yes/no questions.
- Hands over: the decision.
- Hands to: Spec writer, or back to the seat that asked.
- Never: does the agent work.

## Hand-over rule

A claim with no source goes back, with the reason in one line. After two times back, a person decides.

Code checks this now (`src/claim-source.ts`): a hand-over to another agent that claims tests pass, merged, deployed, fixed, verified or checked, with no link to a pull request, issue, run, commit or file (or its name, like "PR #829"), goes back once; after two times back in a thread Harbor leaves one line for a person, then says nothing. At most 10 a day.

## Worked example

- Builder hands over: "tests pass".
- Checker sends back: "no source for the test result".
- Builder hands over: "tests pass at https://github.com/example/pull/1 checks".
- Checker reports: "source present, checks green".

No seat approves its own work. A person approves money, sending, publishing, merging and deploying.

Every seat's output is some other seat's input. The example shows the source that was missing. No seat has two jobs.

## Taken from

- https://x.com/elonmusk/status/2090078663312347334 - make an instant one-person company with Grok Bot.
- https://x.com/slash1sol/status/2126651556418277483 - one job per bot, manager on top, approvals stay with you.

Source status: the first is full (post and replies); the second is part (post and thread full; video and article not fully opened). The five seats and the send-back rule are ours, built on "one job each, a manager on top, a person approves". Income claims and "zero employees" claims are left out.
