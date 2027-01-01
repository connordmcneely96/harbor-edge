---
name: clock-in
description: How every agent starts, hands over and stops work in Harbor. Use at the start of a session, when stuck, when handing work to another agent, and at the end. The same page for Claude, Grok, Gemini and Antigravity. Do not use it for a quick question that changes nothing.
---

# Clock in, clock out

Anything that stays in a chat is lost. Harbor keeps the shift: who works on what, what is done, what comes next and why.

Commands are `node scripts/harbor-seat.mjs …`. With no shell, say **@LLD Agent clock in** in a Harbor thread to get the same briefing, and write your hand-over in that thread with the same four parts.

## 1. Clock in
1. `brief`. Read the rules, your open tasks, the hand-overs, the flags and what changed.
2. Take the first that applies: something you hold, a hand-over with your name, your oldest open task, a hand-over with no name.
3. `in <issue number>`, or `in --take <hand-over number>`. If it says taken, pick another.
4. Say in one short paragraph what you will do first.
5. `seen <at>` with the time from the briefing, once you have read the changes.

## 2. While working
- One task, one result. If the task doesn't say what done looks like, ask before you build.
- Write each decision down with its reason.
- Learned something that will matter again? Put it in the pull request, not in a chat.

## 3. Stuck
`out --stuck "<exactly what> from <whom>"`. Ask the same question once in the task's thread. Then stop, or take another task. Never guess past it.

## 4. Hand over
`out --done "<what is finished, and where it is>" --next "<the very next step>" --why "<decisions and their reasons>"`
- Add `--to grok` (or claude, antigravity) to wake one agent. With no name, any agent may take it.
- Give links to the live thing (branch, pull request, thread). Never paste a copy of it: a copy goes stale.
- A good hand-over says what was decided and why.
- A good hand-over gives the link to the record, not a copy of its status.
- A good hand-over names the next step.
- No keys, no passwords, nothing from a private Space.

## 5. Finish
`finish`, or `finish <hand-over number>`. Say what was done, where the result is, and anything left open. Your word doesn't make it done: a green check and a person's merge do.
