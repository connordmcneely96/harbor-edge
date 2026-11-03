# Hume Audio Decisions: for coding agents

Source: [For coding agents | Hume API](https://dev.hume.ai/audio-decisions/docs/for-coding-agents) (issue #30, session S6, nodes NP-FABRIC-ADAPTER / NP-FABRIC-REGISTRY).
Code: `HUME_SKILL`, `parseHumeQuestions`, `buildHumeRequest`, `audioDecisions` in `src/agent.ts`; route in `src/worker.ts`; tests in `test/agent.test.mjs`.

> **Unverified:** this page and the code were written without reading dev.hume.ai (the build run had no web access). Before relying on them, check the Hume endpoint URL, the MCP server URL and the question fields against Hume's docs. They're in one place: `HUME_SKILL` in `src/agent.ts`.

## Skill setup (what a coding agent needs)

| What | Where |
|---|---|
| Docs index for agents | `https://dev.hume.ai/llms.txt` (add `.md` to any docs page for Markdown) |
| This guide | `https://dev.hume.ai/audio-decisions/docs/for-coding-agents` |
| Docs MCP server (search + fetch docs) | `HUME_SKILL.mcp` (unverified URL) |
| Skill | Hume publishes an "Audio Decisions" skill (CLI install, or copy it manually into the agent's skills folder). Not installed in this repo. |
| Key | `HUME_API_KEY` (Worker secret; not set yet, see "Turning it on") |

## Harbor's endpoint

`POST https://<APEX_DOMAIN>/audio-decisions`

- Auth: `Authorization: Bearer <HARBOR_INTERNAL_KEY>`. Without it the answer is a plain 404, so the public can't spend Hume credit.
- Body: `multipart/form-data` with two fields:
  - `questions`: JSON text. One question object, a list of them, or `{"questions":[…]}`.
  - `audio`: the audio file (at most 25 MB).
- Harbor checks the shape, adds `X-Hume-Api-Key` and forwards the same two fields to Hume. Hume's response is returned as is.

| Status | Meaning |
|---|---|
| Hume's status | Forwarded: Hume's own answer (answers, probabilities, spans) |
| 400 | Missing/empty `audio`, missing `questions`, bad JSON, unknown type, `choice` with fewer than 2 options |
| 404 | Missing or wrong internal key |
| 405 / 415 / 413 | Not POST / not multipart / audio too big |
| 502 | Hume couldn't be reached |
| 503 | `HUME_API_KEY` isn't set |

### Question types

| `type` | Use | Fields Harbor checks |
|---|---|---|
| `noul` | Hume's yes/no-style judgement (name as given in Hume's docs) | `type` |
| `choice` | Pick one of several options | `options`: at least 2 non-empty strings |
| `score` | A rating on a scale | `type` |
| `span` | Where in the audio something happens (time spans) | `type` |

Any other fields (criteria, question text, scale bounds…) pass through unchanged. Write clear, single-criterion questions: one thing per question.

## Examples

Choice question (the issue's acceptance check):

```sh
curl -X POST "https://$APEX_DOMAIN/audio-decisions" \
  -H "Authorization: Bearer $HARBOR_INTERNAL_KEY" \
  -F 'questions={"type":"choice","options":["A","B"]}' \
  -F 'audio=@test.wav'
```

Several questions at once:

```sh
curl -X POST "https://$APEX_DOMAIN/audio-decisions" \
  -H "Authorization: Bearer $HARBOR_INTERNAL_KEY" \
  -F 'questions=[{"type":"score","criteria":"How calm does the speaker sound?"},{"type":"span","criteria":"When does the speaker mention a price?"}]' \
  -F 'audio=@call.mp3'
```

From TypeScript (Worker or Node 22+):

```ts
import { buildHumeRequest, parseHumeQuestions } from "./src/agent";

const parsed = parseHumeQuestions('{"type":"choice","options":["A","B"]}');
if (!parsed.ok) throw new Error(parsed.error);
const res = await fetch(buildHumeRequest(parsed.questions, audioBlob, env.HUME_API_KEY, "test.wav"));
const answer = await res.json();
```

The request Hume receives:

```
POST <HUME_SKILL.endpoint>
X-Hume-Api-Key: <HUME_API_KEY>
Content-Type: multipart/form-data; boundary=…

--…  name="questions"
{"type":"choice","options":["A","B"]}
--…  name="audio"; filename="test.wav"
<bytes>
```

## Turning it on (needs Connor)

1. Add a GitHub Actions secret `HUME_API_KEY`, and have `.github/workflows/deploy.yml` / `setup.sh` push it as a Worker secret. That's deploy config, so builders don't do it.
2. Deploy, then run the first curl above from any HTTP client on the phone. Before step 1 it answers 503 ("HUME_API_KEY is not set"), which shows the route is live.
