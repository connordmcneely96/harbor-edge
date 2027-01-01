# Skill results (runway 159)

Harbor says beside each skill whether it was tried against not having it.
Nothing here is made by Harbor: a person runs the tasks and saves what came out.
No folder for a skill means "not tested". That is the truth, not a fault.

## Make one by hand

1. Pick the skill. Make the folder `docs/skill-evals/<skill>/` (the skill's exact id).
2. Write **five held-out tasks or more**. Never copy their text or id into the skill.
3. Run each task **more than once** (k runs), **without** the skill and **with** it.
   Use the same model and the same settings for both.
4. Save `results.json` in the folder:

```json
{
  "skill": "<skill id>",
  "fingerprint": "<64 hex, node scripts/skill-pins.mjs>",
  "ranBy": "who ran it",
  "model": "which model",
  "k": 3,
  "tasks": [
    { "id": "h1", "set": "held-out", "prompt": "…", "withoutRuns": [true, false, true], "withRuns": [true, true, true] }
  ],
  "triggers": {
    "shouldStart": [{ "id": "s1", "started": true }],
    "shouldNotStart": [{ "id": "n1", "started": false }]
  }
}
```

5. Starting: **three asks that should start the skill and three that should not**.
   `started` is true when it started. No `triggers` at all reads "not tried".
6. Check it: `node scripts/skill-eval.mjs docs/skill-evals/<skill>`, then `npm run registry`
   and copy `src/skills-data.ts` into `setup.sh`.

## What the words mean

- Verdicts: helps, no difference, harms, too few, not valid, or not tested.
- The fingerprint ties the verdict to one version. Change the skill and it reads
  "tested before it changed" until it is tried again.
- "Harms" also shows in `@LLD Agent skills`. It blocks nothing.
- `npm test` fails on a folder it cannot read or one for a skill that is gone.
