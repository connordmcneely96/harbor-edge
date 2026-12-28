// 639G · src/app-models.ts: Open WebUI's models, answered by Harbor's AI binding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelsRoute, MODELS_BASE, type ModelsEnv } from "../src/app-models.ts";
import { OPEN_WEBUI_MODELS, OPEN_WEBUI_EMBED_MODEL, OpenWebUIContainer } from "../src/apps.ts";

const M = OPEN_WEBUI_MODELS[0];
type Call = { model: string; input: any; options: any };
function ai(answer: unknown): { env: ModelsEnv; calls: Call[] } {
  const calls: Call[] = [];
  const run = async (model: string, input: any, options: any) => { calls.push({ model, input, options }); if (answer instanceof Error) throw answer; return answer; };
  return { env: { AI: { run } as never, AI_GATEWAY: "default" }, calls };
}
const post = (path: string, body: unknown, env: ModelsEnv) =>
  modelsRoute(new Request(`${MODELS_BASE}${path}`, { method: "POST", body: JSON.stringify(body) }), env, OPEN_WEBUI_MODELS, OPEN_WEBUI_EMBED_MODEL);
const chat = (env: ModelsEnv, more: object = {}) => post("/chat/completions", { model: M, messages: [{ role: "user", content: "hello" }], ...more }, env);
const stream = (...parts: string[]) => new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
const events = (t: string) => t.trim().split("\n\n").map((l) => l.replace(/^data: /, ""));
const said = (t: string) => events(t).filter((e) => e !== "[DONE]").map((e) => JSON.parse(e).choices[0]?.delta?.content ?? "").join("");

test("a chat goes through AI Gateway as private and uncached, with room to answer; stray fields stay behind", async () => {
  const { env, calls } = ai({ choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }], usage: { total_tokens: 3 } });
  const res = await chat(env, { user: "connor", metadata: { a: 1 }, stream_options: { include_usage: true }, temperature: 0.2 });
  assert.equal(((await res.json()) as any).choices[0].message.content, "hi");
  assert.deepEqual(calls[0].options.gateway, { id: "default", skipCache: true, metadata: { agent: "open-webui", task: "chat", data: "private" } });
  assert.deepEqual(calls[0].input, { max_tokens: 4096, messages: [{ role: "user", content: "hello" }], temperature: 0.2 });
});
test("every answer shape becomes an OpenAI chat completion", async () => {
  for (const out of [{ response: "hi" }, { output_text: "hi" }, { output: [{ type: "reasoning", content: [{ text: "no" }] }, { type: "message", content: [{ text: "hi" }] }] }]) {
    const j = (await (await chat(ai(out).env)).json()) as any;
    assert.equal(j.object, "chat.completion");
    assert.equal(j.choices[0].message.content, "hi");
  }
});
test("streams: each shape becomes OpenAI chunks, split lines and accents survive, one [DONE] at the end", async () => {
  const bytes = new TextEncoder().encode('data: {"response":"é!"}\n\ndata: [DONE]\n\n');
  const cut = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
  const cases: [ReadableStream, string][] = [
    [cut, "é!"],
    [stream('data: {"choices":[{"index":0,"delta":{"content":"he"}}]}\n\nda', 'ta: {"choices":[{"index":0,"delta":{"content":"llo"}}]}\n\ndata: [DONE]\n\n'), "hello"],
    [stream('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hey"}\n\n'), "hey"],
  ];
  for (const [s, want] of cases) {
    const res = await chat(ai(s).env, { stream: true });
    assert.match(res.headers.get("content-type")!, /text\/event-stream/);
    const t = await res.text();
    assert.equal(said(t), want);
    assert.equal(events(t).filter((e) => e === "[DONE]").length, 1);
  }
  assert.equal(said(await (await chat(ai({ response: "whole" }).env, { stream: true })).text()), "whole", "a model that ignores stream");
});
test("a failure is readable text in the chat, with limits marked as limits", async () => {
  const bad = await chat(ai(new Error("5007: No such model")).env, { stream: true });
  assert.equal(bad.status, 502);
  assert.match(((await bad.json()) as any).error.message, /model call failed: 5007/);
  assert.equal((await chat(ai(new Error("429 Too Many Requests")).env)).status, 429);
  assert.match(((await (await chat({})).json()) as any).error.message, /AI binding is missing/);
});
test("only the listed models and routes; embeddings match what was asked for", async () => {
  const { env, calls } = ai({ data: [[1, 2], [3, 4]] });
  assert.equal((await post("/chat/completions", { model: "@cf/other/model", messages: [] }, env)).status, 404);
  assert.equal((await post("/images", {}, env)).status, 404);
  assert.equal(calls.length, 0);
  const j = (await (await post("/embeddings", { model: OPEN_WEBUI_EMBED_MODEL, input: ["a", "b"] }, env)).json()) as any;
  assert.deepEqual(j.data.map((d: any) => d.embedding), [[1, 2], [3, 4]]);
  assert.deepEqual(calls[0].input, { text: ["a", "b"] });
  assert.equal((await post("/embeddings", { model: OPEN_WEBUI_EMBED_MODEL, input: "a" }, env)).status, 502, "a count that doesn't match is refused");
});
test("the container's inside address is wired to this route", () => {
  assert.deepEqual(Object.keys((OpenWebUIContainer as any).outboundByHost), [new URL(MODELS_BASE).hostname]);
});
