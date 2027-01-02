# Start from bots that already work

Ten bot designs people say they run, sorted by use to a two-person software team. Ask for three, build one, run it a week, then the next.

They come from one article that sums up the official Grok Bot guides and the builders' own posts. We did not watch any of them run, so **the proof for all ten is "claimed only"**. Approvals and measures marked (ours) are our own.

## 1. Bug fix

- Made by: Ryan Perry, game studio
- Reads: error reports
- Writes: a fix, or a note when it is not obvious
- How often: every night
- Needs a yes for: merging (ours)
- After a week, count: bugs fixed that stayed fixed (ours)

## 2. Website Ops

- Made by: Josh Kim
- Reads: a request for a page
- Writes: a pull request
- How often: on request
- Needs a yes for: merging (ours)
- After a week, count: pull requests merged without rework (ours)

## 3. Engineering manager ("Emily")

- Made by: Kevin Niparko, product manager
- Reads: technical work to split
- Writes: tickets, each with a goal and a check
- How often: on request
- Needs a yes for: starting a new agent (ours)
- After a week, count: tickets done on the first try (ours)

## 4. Head of operations ("Jenny")

- Made by: Lingxi Li, engineer
- Reads: each bot's day
- Writes: one brief: shipped, stuck, needs a yes
- How often: every day, 5:00
- Needs a yes for: merging (ours)
- After a week, count: stuck work found before a person saw it (ours)

## 5. Product helper ("PM Pete")

- Made by: Kevin Niparko
- Reads: long threads
- Writes: a proposal or a page
- How often: on request
- Needs a yes for: sending it on (ours)
- After a week, count: pages used as written (ours)

## 6. Morning analyst ("Ashley")

- Made by: Kevin Niparko
- Reads: the dashboard
- Writes: a short note on what moved
- How often: every morning
- Needs a yes for: nothing; it only reads (ours)
- After a week, count: notes that led to a change (ours)

## 7. Inbox Manager

- Made by: Josh Kim
- Reads: the inbox, read only
- Writes: a list of what is urgent
- How often: weekdays, 9:05 and 16:05
- Needs a yes for: any reply (ours)
- After a week, count: urgent mail missed (aim for none) (ours)

## 8. Intel Scout

- Made by: Josh Kim
- Reads: news and posts
- Writes: what was missed
- How often: 8:00 and 17:00
- Needs a yes for: posting (ours)
- After a week, count: items a person kept (ours)

## 9. Code gardener ("samwise")

- Made by: Lauren Tan, works on Grok Bot
- Reads: the codebase
- Writes: small clean-ups
- How often: on a routine
- Needs a yes for: merging (ours)
- After a week, count: clean-ups merged, and any that broke a test (ours)

## 10. Front door ("Bot Boss")

- Made by: Josh Kim
- Reads: messages to the crew
- Writes: one morning board; an afternoon note only if something changed
- How often: every morning
- Needs a yes for: live ads, bids, budgets (ours)
- After a week, count: messages a person had to forward by hand (ours)

## The first three

Bug fix, Website Ops, Engineering manager. They end in a pull request or a ticket, so a person can check the result in one place.

**Build first: Bug fix.** Reports come in already, and a fixed bug is easy to count. Start it on request, not nightly.

One at a time: `@LLD Agent try bot <name>, for <job>`, `@LLD Agent bot verdict keep|change|stop, <why>`, `@LLD Agent bot trials`. A second trial is refused for seven days.

## The rules these teams share

- One boss that never does the work, and at most six bots on a project.
- Each bot has one job and things it may never do.
- Start with two bots. Add one only when the boss has nowhere to send a kind of task.
- Bots on one account share one computer, so leave no key there.

Left out: bots that message strangers, trade, or need a password.

## Taken from

- https://x.com/0xShoopy/status/2130682845534228903 (read in review on 31 Dec 2026, all but parts of charts 7 and 8 and the pictures). It names the official guides under grok.com/guides/bot; those were not opened.
- https://x.com/milesdeutscher/status/2127517282616410348 (ask for three, build one). It links to https://grokbotguide.dev, whose front page lists no designs as text.
- Our own notes: `docs/grok-bot-guide/grok-bot-guide.md`
