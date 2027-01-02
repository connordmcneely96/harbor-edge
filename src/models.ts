/**
 * Model routing for Harbor's agents (632A, 632B): pinned code — not a model —
 * picks the model for each job, every Workers AI call goes through Cloudflare
 * AI Gateway (logged, with token counts and cost), and private text never goes
 * to a provider that may train on it.
 *
 * Data rule (632B): Gemini's free tier may use prompts for training, so it only
 * ever receives PUBLIC source content (a public video, post or page). Anything
 * that carries our plan, our team's threads or a person's note is "private" and
 * goes to Workers AI open models, which don't train on customer data.
 *
 * Change a model or a route → bump ROUTER_VERSION and say why in the PR.
 */
import type { Env } from "./worker";

export const ROUTER_VERSION = "router-v3"; // v3: team items read on Workers AI, never Gemini's free tier (630Y, runway 19)

export type Task = "intake.read" | "intake.score" | "sprint.plan" | "spec.write" | "lld.answer";
export type Agent = "intake" | "sprint" | "spec" | "lld";
export type Route = { provider: "workers-ai" | "gemini"; model: string; tier: 0 | 1 | 2; data: "public" | "private"; agent: Agent; task: Task };

export const QWEN = "@cf/qwen/qwen3-30b-a3b-fp8";
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const GEMINI = "gemini-3.8-flash";

/**
 * 630Y (runway 19): what a provider may receive. Workers AI open models (Cloudflare) and Anthropic's API don't
 * train on customer data. Gemini's free tier may, so it gets public items only. Pinned; a test holds it.
 */
export const NO_TRAINING: readonly Route["provider"][] = ["workers-ai"];
export type DataClass = "public" | "team";

/** Throws before any call that would send team data to a provider that may train on it. */
export function assertDataRule(r: Route, cls: DataClass): void {
  if (cls === "team" && !NO_TRAINING.includes(r.provider)) {
    throw new Error(`data rule: ${r.task} would send team data to ${r.provider}; team data goes only to ${NO_TRAINING.join(", ")}`);
  }
}

/** The status line for the data rules. */
export function dataRulesLine(env: Env): string {
  return env.GEMINI_API_KEY
    ? "🔒 Data rules: plans, notes, threads, private-Space saves and secret links → Workers AI only (no training). Gemini's free tier reads public pages and videos only."
    : "🔒 Data rules: everything goes to Workers AI (no training). Gemini is off.";
}

export function route(task: Task, env: Env, cls: DataClass = "public"): Route {
  switch (task) {
    case "intake.read": // public source → summary and insights; Gemini can watch a YouTube video by URL
      if (cls === "team") return { provider: "workers-ai", model: env.SCORE_MODEL || QWEN, tier: 1, data: "private", agent: "intake", task };
      return env.GEMINI_API_KEY
        ? { provider: "gemini", model: env.GEMINI_MODEL || GEMINI, tier: 0, data: "public", agent: "intake", task }
        : { provider: "workers-ai", model: env.SCORE_MODEL || QWEN, tier: 0, data: "public", agent: "intake", task };
    case "intake.score": // the plan + the person's note → priority fields
      return { provider: "workers-ai", model: env.SCORE_MODEL || QWEN, tier: 1, data: "private", agent: "intake", task };
    case "sprint.plan": // the plan + cards → the weekly proposal
      return { provider: "workers-ai", model: env.SPRINT_MODEL || env.SCORE_MODEL || QWEN, tier: 1, data: "private", agent: "sprint", task };
    case "spec.write": // a card + its source + the target repo's rules → a GOAL spec (private: plan, notes, repo rules)
      return { provider: "workers-ai", model: env.SPEC_MODEL || env.SPRINT_MODEL || env.SCORE_MODEL || QWEN, tier: 1, data: "private", agent: "spec", task };
    case "lld.answer": // a team thread → a reply
      return { provider: "workers-ai", model: env.AGENT_MODEL || GEMMA, tier: 0, data: "private", agent: "lld", task };
  }
}

/** Workers AI list prices, USD per million tokens (input, output), Cloudflare pricing page, Oct 2026. */
export const PRICES: Record<string, [number, number]> = {
  [QWEN]: [0.051, 0.335],
  [GEMMA]: [0.1, 0.3],
  "@cf/openai/gpt-oss-120b": [0.35, 0.75],
  "@cf/openai/gpt-oss-20b": [0.2, 0.3],
  "@cf/zai-org/glm-5.3-flash": [0.15, 0.5],
  "@cf/zai-org/glm-4.7-flash": [0.06, 0.4],
};

export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const [pin, pout] = PRICES[model] ?? [1, 4]; // unknown model: assume expensive, so caps stay conservative
  return (tokensIn * pin + tokensOut * pout) / 1_000_000;
}

export class BudgetError extends Error {}

type ChatMsg = { role: "system" | "user" | "assistant"; content: string };
/** tokensIn/tokensOut/cachedIn are what the provider reported; null = not reported (never a guess, never 0). */
export type Completion = { text: string; usd: number; model: string; tokensIn?: number | null; tokensOut?: number | null; cachedIn?: number | null };

/** Workers AI, through AI Gateway unless AI_GATEWAY is "off". */
export async function workersAI(env: Env, r: Route, messages: ChatMsg[], maxTokens = 1200): Promise<Completion> {
  if (r.provider !== "workers-ai") throw new Error(`route ${r.task} is not a Workers AI route`);
  const gateway = (env.AI_GATEWAY ?? "default").trim();
  const options = gateway && gateway !== "off" ? { gateway: { id: gateway, metadata: { agent: r.agent, task: r.task, router: ROUTER_VERSION, data: r.data } } } : {};
  let out: Record<string, any>;
  try {
    out = (await env.AI.run(r.model as Parameters<Ai["run"]>[0], { messages, max_tokens: maxTokens } as never, options as never)) as Record<string, any>;
  } catch (err) {
    if (/\b429\b|budget|spend limit/i.test(String(err))) throw new BudgetError(`AI Gateway refused ${r.task}: ${String(err).slice(0, 160)}`);
    throw err;
  }
  const raw = out.response ?? out.choices?.[0]?.message?.content ?? out.output_text ?? "";
  const text = stripThinking(typeof raw === "string" ? raw : JSON.stringify(raw));
  const inTok = Number(out.usage?.prompt_tokens ?? 0) || Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4);
  const outTok = Number(out.usage?.completion_tokens ?? 0) || Math.ceil(text.length / 4);
  const said = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const u = out.usage as Record<string, any> | undefined;
  const cachedIn = said(u?.prompt_tokens_details?.cached_tokens ?? u?.cached_tokens);
  return { text, usd: costUsd(r.model, inTok, outTok), model: r.model, tokensIn: said(u?.prompt_tokens), tokensOut: said(u?.completion_tokens), cachedIn };
}

/** Gemini, for PUBLIC content only. Through AI Gateway when CF_AIG_TOKEN and CF_ACCOUNT_ID are set. */
export async function geminiPublic<T>(env: Env, r: Route, parts: unknown[], schema: unknown, maxOutputTokens = 2048): Promise<{ data: T; status: number }> {
  if (r.provider !== "gemini") throw new Error(`route ${r.task} is not a Gemini route`);
  if (r.data !== "public") throw new Error(`refused: ${r.task} carries private data and may not go to Gemini's free tier (632B)`);
  const gateway = (env.AI_GATEWAY ?? "default").trim();
  const viaGateway = !!(env.CF_AIG_TOKEN && env.CF_ACCOUNT_ID && gateway && gateway !== "off");
  const url = viaGateway
    ? `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${gateway}/google-ai-studio/v1beta/models/${r.model}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${r.model}:generateContent`;
  const headers: Record<string, string> = { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! };
  if (viaGateway) {
    headers["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;
    headers["cf-aig-metadata"] = JSON.stringify({ agent: r.agent, task: r.task, router: ROUTER_VERSION, data: r.data });
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", responseSchema: schema, maxOutputTokens, temperature: 0.3 } }),
  });
  const json = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
  if (!res.ok) {
    const e = new Error(`Gemini ${res.status}: ${json.error?.message ?? "failed"}`) as Error & { status?: number };
    e.status = res.status;
    throw e;
  }
  return { data: JSON.parse((json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) as T, status: res.status };
}

/** Qwen3 and others may think out loud first; keep only the answer. */
export function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();
}

/** The first JSON object in a model's reply (fenced or bare). */
export function extractJson<T>(text: string): T {
  const t = stripThinking(text);
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const src = fenced ?? t;
  const start = src.indexOf("{");
  const end = src.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the model's reply");
  return JSON.parse(src.slice(start, end + 1)) as T;
}

/** "intake:3,sprint:2,lld:2" → caps in USD per ISO week. */
export function weeklyCaps(spec?: string): Record<Agent, number> {
  const caps: Record<Agent, number> = { intake: 3, sprint: 2, spec: 1, lld: 2 };
  for (const part of (spec ?? "").split(",")) {
    const [k, v] = part.split(":").map((s) => s.trim());
    if (k && v && k in caps && Number.isFinite(Number(v)) && Number(v) >= 0) caps[k as Agent] = Number(v);
  }
  return caps;
}
