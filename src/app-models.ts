// 639G: Open WebUI's way to the models, inside Cloudflare.
//
// The container calls http://models.harbor.internal/v1 (a name that exists only inside it). Cloudflare hands that
// request to this Worker (src/apps.ts, outboundByHost), which calls Workers AI through its own AI binding and
// AI Gateway, the same way Harbor's agents do. No key and no outside connection. Nothing else can reach this code:
// it has no public route.
//
// Speaks the OpenAI shapes Open WebUI expects, whichever shape the model answers in. A failure comes back as
// readable text for the chat, because Open WebUI hides connection errors behind one general message.

export const MODELS_HOST = "models.harbor.internal";
export const MODELS_BASE = `http://${MODELS_HOST}/v1`;

export interface ModelsEnv {
  AI?: Pick<Ai, "run">;
  AI_GATEWAY?: string;
}

/** Workers AI stops at 256 tokens unless told otherwise, which a reasoning model can spend before it answers. */
const DEFAULT_MAX_TOKENS = 4096;
/** Request fields passed on. Everything else Open WebUI may add (user, metadata, stream_options) stays here. */
const PASS = ["messages", "temperature", "top_p", "top_k", "seed", "stop", "frequency_penalty", "presence_penalty", "response_format", "tools", "tool_choice", "reasoning_effort"];

type Json = Record<string, any>;

function fail(status: number, message: string): Response {
  return Response.json({ error: { message, type: "harbor", code: status } }, { status });
}

/** The answer text in any of the shapes Workers AI models use, or null when the object holds none. */
function answerText(o: Json): string | null {
  if (typeof o.response === "string") return o.response;
  if (o.response && typeof o.response === "object") return JSON.stringify(o.response);
  if (typeof o.output_text === "string") return o.output_text;
  if (Array.isArray(o.output)) {
    return o.output.filter((p: Json) => p?.type === "message").flatMap((p: Json) => p.content ?? []).map((c: Json) => c?.text ?? "").join("");
  }
  return null;
}

/** One finished answer as an OpenAI chat completion. */
export function toCompletion(out: Json, model: string): Json {
  if (Array.isArray(out.choices)) return { ...out, model };
  return {
    id: `chatcmpl-${crypto.randomUUID()}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: "assistant", content: answerText(out) ?? "" }, finish_reason: "stop" }],
    ...(out.usage ? { usage: out.usage } : {}),
  };
}

/** One streamed event as an OpenAI chunk, or null when it carries nothing to show. */
export function toChunk(o: Json, model: string, id: string): Json | null {
  if (Array.isArray(o.choices) || o.error) return o;
  const text = typeof o.response === "string" ? o.response : o.type === "response.output_text.delta" ? String(o.delta ?? "") : "";
  if (!text && !o.usage) return null;
  return {
    id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model,
    choices: text ? [{ index: 0, delta: { content: text }, finish_reason: null }] : [],
    ...(o.usage ? { usage: o.usage } : {}),
  };
}

/** Rewrites the model's event stream, line by line, and always ends it with [DONE]. */
export function openAIStream(body: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  const line = (raw: string, out: TransformStreamDefaultController<Uint8Array>) => {
    const data = raw.trim().replace(/^data:\s*/, "");
    if (!raw.trim().startsWith("data:") || !data || data === "[DONE]") return;
    let o: Json;
    try { o = JSON.parse(data) as Json; } catch { return; }
    const chunk = toChunk(o, model, id);
    if (chunk) out.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  };
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(part, out) {
      buf += dec.decode(part, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const l of lines) line(l, out);
    },
    flush(out) {
      line(buf + dec.decode(), out);
      out.enqueue(enc.encode("data: [DONE]\n\n"));
    },
  }));
}

export async function modelsRoute(request: Request, env: ModelsEnv, models: readonly string[], embedModel: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && path === "/v1/models") {
    return Response.json({ object: "list", data: models.map((id) => ({ id, object: "model", owned_by: "workers-ai" })) });
  }
  if (request.method !== "POST" || (path !== "/v1/chat/completions" && path !== "/v1/embeddings")) return fail(404, "Harbor has no such model route.");
  const ai = env.AI;
  if (!ai) return fail(500, "Harbor's AI binding is missing. Run Deploy Harbor.");
  const body = (await request.json().catch(() => null)) as Json | null;
  if (!body || typeof body !== "object") return fail(400, "The request was not readable JSON.");

  const model = String(body.model ?? "");
  const embed = path === "/v1/embeddings";
  if (embed ? model !== embedModel : !models.includes(model)) return fail(404, `Harbor does not offer the model "${model.slice(0, 80)}".`);
  const gateway = (env.AI_GATEWAY || "default").trim();
  // skipCache: these are people's private chats, so one person's answer is never kept for another.
  const options = gateway !== "off" ? { gateway: { id: gateway, skipCache: true, metadata: { agent: "open-webui", task: embed ? "embed" : "chat", data: "private" } } } : {};
  const run = (input: Json) => ai.run(model as never, input as never, options as never) as Promise<unknown>;

  try {
    if (embed) {
      const text = (Array.isArray(body.input) ? body.input : [body.input]).map((t: unknown) => String(t ?? ""));
      const out = (await run({ text })) as Json;
      if (!Array.isArray(out.data) || out.data.length !== text.length) return fail(502, "The embedding model gave no usable answer.");
      return Response.json({
        object: "list", model,
        data: out.data.map((v: number[] | Json, index: number) => ({ object: "embedding", index, embedding: Array.isArray(v) ? v : v.embedding })),
        usage: { prompt_tokens: out.usage?.prompt_tokens ?? 0, total_tokens: out.usage?.total_tokens ?? 0 },
      });
    }
    const input: Json = { max_tokens: body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_MAX_TOKENS };
    for (const k of PASS) if (body[k] !== undefined && body[k] !== null) input[k] = body[k];
    if (!body.stream) return Response.json(toCompletion((await run(input)) as Json, model));
    const out = await run({ ...input, stream: true });
    const sse = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" };
    if (out instanceof ReadableStream) return new Response(openAIStream(out as ReadableStream<Uint8Array>, model), { headers: sse });
    // A model that ignores "stream" answers in one piece; send it as a stream of one.
    const whole = toCompletion(out as Json, model);
    const one = { ...whole, object: "chat.completion.chunk", choices: whole.choices.map((c: Json) => ({ index: c.index ?? 0, delta: c.message, finish_reason: c.finish_reason ?? "stop" })) };
    return new Response(`data: ${JSON.stringify(one)}\n\ndata: [DONE]\n\n`, { headers: sse });
  } catch (err) {
    const why = String((err as Error)?.message ?? err).slice(0, 200);
    console.error(JSON.stringify({ msg: "open webui model call failed", model, why }));
    const limited = /\b429\b|budget|spend limit|rate limit|capacity/i.test(why);
    return fail(limited ? 429 : 502, limited ? `The model is at its limit right now: ${why}` : `The model call failed: ${why}`);
  }
}
