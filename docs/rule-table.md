# Rule table

Made by `node scripts/rule-table.mjs --out docs/rule-table.md`. A file keeps a rule only with a comment `enforces: <rule id>`; `npm test` fails when a mark names a rule that is gone. A rule with no mark is not a failure. Rules kept in `.github/` or `.claude/` are not marked here (those folders are off limits to builders); a person marks them.

## Only words keep these (7)

Rules only words keep (nothing enforces them). Each needs a check, strongest fix first: change the code so it can't happen, then a type, then a test or lint rule whose message says what to do, then a skill, then a person.

- `r-668786f1` Never tell them to run something on a computer.
- `r-7e37d824` The agent key is added by the machine's network secret; never put it in a file, an argument or chat.
- `r-04723162` Never commit secrets.
- `r-0c731875` Don't put Cloudflare Access in front of `/mcp`, `/v1/live`, `/.well-known/*` or `/oauth/*`.
- `r-53086e39` Import them; don't redeclare.
- `r-03590167` Every write on GitHub goes through `gh()`, which logs what kind, where and how it ended; never the words.
- `r-dbda13ce` Don't write `.catch(() => [])` around a look-up that guards a write.

Turn into a check next: `r-dbda13ce` (AGENTS.md line 86).

## All rules

| Rule id | Rule | Whole sentence | Enforced by | Where | Change | AGENTS.md line |
| --- | --- | --- | --- | --- | --- | --- |
| r-668786f1 | Never tell them to run something on a computer. | Never tell them to run something on a computer. | nothing | nothing | same | 3 |
| r-7e37d824 | never put it in a file, an argument or chat. | The agent key is added by the machine's network secret; never put it in a file, an argument or chat. | nothing | nothing | same | 16 |
| r-04723162 | Never commit secrets. | Never commit secrets. | nothing | nothing | same | 31 |
| r-0c731875 | Don't put Cloudflare Access in front of `/mcp`, `/v1/live`, `/.well-known/*` or `/oauth/*`. | Don't put Cloudflare Access in front of `/mcp`, `/v1/live`, `/.well-known/*` or `/oauth/*`. | nothing | nothing | same | 35 |
| r-53086e39 | don't redeclare. | Import them; don't redeclare. | nothing | nothing | same | 37 |
| r-ea42ac08 | never go around it. | `assertDataRule` stops the rest: never go around it. | test | test/data-rules.test.ts:41 | same | 56 |
| r-c6a7b0d2 | never offer one in the app. | `APPROVE` in `src/intake.ts` turns ✅ 👍 🚀 ✔️ into a build: never offer one in the app. | test | test/harbor-app.test.mjs:285 | same | 59 |
| r-03590167 | never the words. | Every write on GitHub goes through `gh()`, which logs what kind, where and how it ended; never the words. | nothing | nothing | same | 86 |
| r-dbda13ce | Don't write `.catch(() => [])` around a look-up that guards a write. | Don't write `.catch(() => [])` around a look-up that guards a write. | nothing | nothing | same | 86 |
| r-93d7529c | Never put a real name, message or plan there: | Never put a real name, message or plan there: this repo is public. | test | test/look.test.ts:23 | same | 96 |
| r-a649c2e9 | Never upload a copy as an artifact. | Never upload a copy as an artifact. | test | test/backups.test.mjs:52 | same | 99 |
| r-da9171ca | don't loosen that policy. | GitHub switches `pull_request_target` off on public repos, so it is not a workflow; don't loosen that policy. | test | test/guard.test.ts:44 | same | 102 |
