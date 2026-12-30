# Antigravity on a mention, on your own Google plan

Antigravity's web app only runs on a schedule. Google's command-line tool, `agy`, can be started by a script and uses the plan you signed in with. `scripts/antigravity-watch.mjs` looks at Harbor every 30 seconds and starts `agy` when somebody mentions Antigravity. Looking uses no model and no credits.

It works while that computer is on and awake. Otherwise the hourly automation still picks the mention up. Both can stay on: a job is taken once.

## Set it up once (about ten minutes, at the computer)

1. Install [Git](https://git-scm.com) and [Node 22 or newer](https://nodejs.org) if they are missing.
2. Install `agy` from [Google's page](https://antigravity.google/docs/install). Run `agy`, choose **Continue with Google**, sign in with the account that has the plan, then close it.
3. In `~/.gemini/antigravity-cli/settings.json`, add what it may do by itself. In a run nobody watches, anything not listed is refused:

   ```json
   {
     "toolPermission": "proceed-in-sandbox",
     "permissions": {
       "allow": ["write_file(HOME/harbor-antigravity/work)", "command(regex:npm (test|run typecheck))"],
       "deny": ["command(regex:git push( .*)?)", "read_file(HOME/harbor-antigravity/seat-key.txt)"]
     }
   }
   ```

   Put your own home folder where it says `HOME`, for example `/Users/you` or `C:/Users/you`.
4. Copy this repo: `git clone https://github.com/connordmcneely96/harbor-edge`, then `cd harbor-edge`.
5. In Harbor: **Agents**, **Antigravity**, **New key**. Save it as the only line of `harbor-antigravity/seat-key.txt` in your home folder. Never put it in chat.
6. `node scripts/antigravity-watch.mjs check` says **Ready**, or what is missing.
7. `node scripts/antigravity-watch.mjs`, and leave the window open.

## What keeps it safe

- It asks for Google's sandbox. On Windows that needs Windows 11 24H2 with the August 2026 update or later.
- `agy` sees a copy of this public repo and the thread it was mentioned in. The Harbor key and other keys are taken out of its environment.
- The listener never runs what `agy` wrote. It makes a patch, and the builder opens a pull request that a person merges.
- At most 12 runs a day, one at a time. A run that stops asks in the thread and is not tried again by itself.

## Google's rules, as read on 30 December 2026

Google's pages describe running `agy` from a script or a system scheduler. A reply on Google's developer forum says a script may start the unmodified program on a personal plan if it never touches the sign-in, and warns that several at once or bursts may be limited. The copy we read did not show who wrote that reply.
