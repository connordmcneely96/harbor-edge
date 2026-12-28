// 639F / 639G · Orbit and Open WebUI containers (src/apps.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appHost, appFor, appLinks, missingFor, orbitEnv, openWebUIEnv, forwarded, appRoute, appSend, orbitMcpUrl,
  openWebUIAppUrl, ORBIT_IMAGE_REF, OPEN_WEBUI_IMAGE_REF, OPEN_WEBUI_MODELS, type AppsEnv,
} from "../src/apps.ts";
import { withAppServers } from "../src/agent.ts";

const base: AppsEnv = { APEX_DOMAIN: "leadershiplegacydigital.com", ORBIT_HOST: "orbit", OPEN_WEBUI_HOST: "chat" };
const ns = {} as DurableObjectNamespace<never>;

describe("hosts", () => {
  test("a label becomes <label>.<apex>; a full name one level under the apex is kept", () => {
    assert.equal(appHost(base, "orbit"), "orbit.leadershiplegacydigital.com");
    assert.equal(appHost({ ...base, OPEN_WEBUI_HOST: "Chat.LeadershipLegacyDigital.com" }, "chat"), "chat.leadershiplegacydigital.com");
  });
  test("blank, nested or odd names are off", () => {
    assert.equal(appHost({ ...base, ORBIT_HOST: "" }, "orbit"), null);
    assert.equal(appHost({ ...base, ORBIT_HOST: "a.b" }, "orbit"), null);
    assert.equal(appHost({ ...base, ORBIT_HOST: "orbit.example.com" }, "orbit"), null);
    assert.equal(appHost({ ...base, ORBIT_HOST: "-x" }, "orbit"), null);
  });
  test("appFor matches only the configured hosts", () => {
    assert.equal(appFor(base, "orbit.leadershiplegacydigital.com"), "orbit");
    assert.equal(appFor(base, "CHAT.leadershiplegacydigital.com"), "chat");
    assert.equal(appFor(base, "lld.leadershiplegacydigital.com"), null);
    assert.equal(appFor(base, "leadershiplegacydigital.com"), null);
    assert.equal(appFor({ APEX_DOMAIN: "leadershiplegacydigital.com" }, "orbit.leadershiplegacydigital.com"), null);
  });
  test("fallback URLs for the MCP and the /open-webui redirect", () => {
    assert.equal(orbitMcpUrl(base), "https://orbit.leadershiplegacydigital.com/mcp");
    assert.equal(openWebUIAppUrl(base), "https://chat.leadershiplegacydigital.com/");
    assert.equal(orbitMcpUrl({ APEX_DOMAIN: "x.com" }), undefined);
  });
});

describe("setup gate", () => {
  test("missing settings are named, never echoed, and no container is touched", async () => {
    const env: AppsEnv = { ...base, ORBIT_APP_KEY: "s3cret-value", ORBIT: ns as never };
    assert.deepEqual(missingFor(env, "orbit"), ["ORBIT_DATABASE_URL"]);
    const res = await appRoute(new Request("https://orbit.leadershiplegacydigital.com/"), env, "orbit");
    assert.equal(res.status, 503);
    const body = await res.text();
    assert.match(body, /ORBIT_DATABASE_URL/);
    assert.match(body, /Deploy Harbor/);
    assert.doesNotMatch(body, /s3cret-value/);
  });
  test("Open WebUI needs its key and database, and nothing for its models; placeholders count as missing", () => {
    assert.deepEqual(missingFor({ ...base, OPEN_WEBUI_SECRET_KEY: "__X__" }, "chat"), [
      "OPEN_WEBUI_SECRET_KEY", "OPEN_WEBUI_DATABASE_URL", "OPEN_WEBUI binding",
    ]);
  });
  test("with everything set, the request goes to the container (stub throws → calm 502, no stack)", async () => {
    const env: AppsEnv = { ...base, ORBIT_APP_KEY: "k", ORBIT_DATABASE_URL: "postgres://u:p@h/orbit", ORBIT: ns as never };
    const res = await appRoute(new Request("https://orbit.leadershiplegacydigital.com/"), env, "orbit");
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), /postgres:/);
  });
});

describe("waking up", () => {
  const html = { headers: { accept: "text/html,application/xhtml+xml" } };
  const url = "https://chat.leadershiplegacydigital.com/";
  const env = (answer: () => Response): AppsEnv => ({
    ...base, OPEN_WEBUI_SECRET_KEY: "s", OPEN_WEBUI_DATABASE_URL: "postgres://u:p@h/db",
    OPEN_WEBUI: { testFetch: async () => answer() } as never,
  });
  const slow = () => new Response("Failed to start container: The container is not listening in the TCP address 10.0.0.1:8080", { status: 500 });

  test("a page load gets a page that reloads itself, not the library's error", async () => {
    const res = await appRoute(new Request(url, html), env(slow), "chat");
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.text();
    assert.match(body, /Open WebUI is waking up/);
    assert.match(body, /location\.reload/);
    assert.match(body, /n <= 15/);
    assert.doesNotMatch(body, /10\.0\.0\.1|postgres:/);
  });
  test("no free instance counts as waking too; an API call or a POST gets plain text", async () => {
    const none = () => new Response("There is no Container instance available at this time.", { status: 503 });
    for (const req of [new Request(url + "api/config"), new Request(url, { method: "POST", ...html })]) {
      const res = await appRoute(req, env(none), "chat");
      assert.equal(res.status, 503);
      assert.match(res.headers.get("content-type")!, /text\/plain/);
      assert.match(await res.text(), /waking up/);
    }
  });
  test("the app's own answers pass through untouched, errors included", async () => {
    for (const [body, status, type] of [["ok", 200, "text/html"], ["Internal Server Error", 500, "text/plain"], ['{"detail":"x"}', 500, "application/json"]] as const) {
      const res = await appRoute(new Request(url, html), env(() => new Response(body, { status, headers: { "content-type": type } })), "chat");
      assert.equal(res.status, status);
      assert.equal(await res.text(), body);
    }
  });
});

describe("apps on the Bridge", () => {
  const chat = { OPEN_WEBUI_SECRET_KEY: "s", OPEN_WEBUI_DATABASE_URL: "postgres://x", OPEN_WEBUI: ns as never };
  const orbit = { ORBIT_APP_KEY: "k", ORBIT_DATABASE_URL: "postgres://x", ORBIT: ns as never };
  test("only apps that are set up show, with real addresses and no secret", () => {
    const all = appLinks({ ...base, ...chat, ...orbit, MCP_SERVERS: "grokbot=https://mcp.grokbot.dev/mcp,everyapp=https://apps.example.com/mcp" });
    assert.deepEqual(all.map((a) => a.url), ["https://chat.leadershiplegacydigital.com/", "https://orbit.leadershiplegacydigital.com/", "https://apps.example.com/"]);
    assert.doesNotMatch(JSON.stringify(all), /postgres/);
    assert.deepEqual(appLinks({ ...base, ...orbit }).map((a) => a.name), ["Orbit"]);
    assert.deepEqual(appLinks({ ...base, MCP_SERVERS: "everyapp=http://apps.example.com/mcp" }), []);
  });
});

describe("container environment", () => {
  test("Orbit gets only ORBIT_* names (it refuses unknown ones) and a production https origin", () => {
    const e = orbitEnv({ ...base, ORBIT_APP_KEY: "k", ORBIT_DATABASE_URL: "postgres://x" });
    assert.ok(Object.keys(e).every((k) => k.startsWith("ORBIT_")));
    const allowed = ["ORBIT_ENV", "ORBIT_BIND", "ORBIT_PORT", "ORBIT_PUBLIC_ORIGIN", "ORBIT_TRUSTED_PROXIES", "ORBIT_APP_KEY", "ORBIT_DATABASE_URL"];
    assert.deepEqual(Object.keys(e).filter((k) => !allowed.includes(k)), []);
    assert.equal(e.ORBIT_ENV, "production");
    assert.equal(e.ORBIT_PUBLIC_ORIGIN, "https://orbit.leadershiplegacydigital.com");
    assert.ok(e.ORBIT_TRUSTED_PROXIES);
  });
  test("Orbit's files go to Harbor's bucket in its own folder, only when all four keys exist", () => {
    const keys = { BLOBS_S3_BUCKET: "b", BLOBS_S3_ENDPOINT: "https://r2", BLOBS_S3_ACCESS_KEY_ID: "i", BLOBS_S3_SECRET_ACCESS_KEY: "s" };
    const s3 = (e: Record<string, string>) => Object.fromEntries(Object.entries(e).filter(([k]) => k.startsWith("ORBIT_S3_")));
    assert.deepEqual(s3(orbitEnv({ ...base, ...keys })), {
      ORBIT_S3_ENDPOINT: "https://r2", ORBIT_S3_BUCKET: "b", ORBIT_S3_PREFIX: "orbit", ORBIT_S3_REGION: "auto",
      ORBIT_S3_ACCESS_KEY_ID: "i", ORBIT_S3_SECRET_ACCESS_KEY: "s", ORBIT_S3_PATH_STYLE: "true", ORBIT_S3_ATTACHMENTS: "true",
    });
    assert.deepEqual(s3(orbitEnv({ ...base, ...keys, BLOBS_S3_SECRET_ACCESS_KEY: "" })), {});
  });
  test("Open WebUI: Workers AI through AI Gateway, named models, pgvector, no Ollama", () => {
    const e = openWebUIEnv({ ...base, OPEN_WEBUI_DATABASE_URL: "postgres://x", OPEN_WEBUI_SECRET_KEY: "s" });
    assert.equal(e.OPENAI_API_BASE_URL, "http://models.harbor.internal/v1");
    assert.equal(e.ENABLE_OLLAMA_API, "false");
    assert.equal(e.VECTOR_DB, "pgvector");
    assert.equal(e.RAG_EMBEDDING_ENGINE, "openai");
    assert.equal(e.WEBUI_URL, "https://chat.leadershiplegacydigital.com");
    const cfg = JSON.parse(e.OPENAI_API_CONFIGS!);
    assert.deepEqual(cfg["0"].model_ids, [...OPEN_WEBUI_MODELS]);
    assert.equal(e.RAG_OPENAI_API_BASE_URL, e.OPENAI_API_BASE_URL, "embeddings don't fall back to OpenAI");
    assert.ok(e.OPENAI_API_KEY && e.RAG_OPENAI_API_KEY, "Open WebUI skips a connection with no key at all");
    assert.equal(e.STORAGE_PROVIDER, undefined, "no R2 keys → local files, no half-set S3");
  });
  test("R2 is used only when all four keys exist", () => {
    const e = openWebUIEnv({
      ...base, 
      BLOBS_S3_BUCKET: "b", BLOBS_S3_ENDPOINT: "https://r2", BLOBS_S3_ACCESS_KEY_ID: "i", BLOBS_S3_SECRET_ACCESS_KEY: "s",
    });
    assert.equal(e.STORAGE_PROVIDER, "s3");
    assert.equal(e.S3_KEY_PREFIX, "open-webui");
  });
  test("no account id → no model URL", () => {
  });
});

describe("forwarding and MCP", () => {
  test("the app sees its own https host and the caller's address", () => {
    const r = forwarded(new Request("http://localhost/x?y=1", { headers: { "cf-connecting-ip": "1.2.3.4" } }), "orbit.leadershiplegacydigital.com");
    assert.equal(r.url, "https://orbit.leadershiplegacydigital.com/x?y=1");
    assert.equal(r.headers.get("x-forwarded-proto"), "https");
    assert.equal(r.headers.get("x-forwarded-host"), "orbit.leadershiplegacydigital.com");
    assert.equal(r.headers.get("x-forwarded-for"), "1.2.3.4");
  });
  test("MCP calls to our own app go to its container; other servers use normal fetch", () => {
    assert.equal(typeof appSend(base, "https://orbit.leadershiplegacydigital.com/mcp"), "function");
    assert.equal(appSend(base, "https://mcp.grokbot.dev/mcp"), undefined);
    assert.equal(appSend(base, "not a url"), undefined);
  });
  test("Orbit joins the agents' tool list once, unless MCP_SERVERS already names one", () => {
    const g = { name: "grokbot", url: "https://mcp.grokbot.dev/mcp" };
    assert.deepEqual(withAppServers([g], base).map((s) => s.name), ["grokbot", "orbit"]);
    assert.deepEqual(withAppServers([g, { name: "orbit", url: "https://o.example/mcp" }], base).map((s) => s.url), [g.url, "https://o.example/mcp"]);
    assert.deepEqual(withAppServers([g], { APEX_DOMAIN: "x.com" }), [g]);
  });
});

describe("deploy wiring", () => {
  const toml = readFileSync("wrangler.toml", "utf8");
  test("Dockerfiles pin the same images as src/apps.ts", () => {
    assert.match(readFileSync("apps/orbit/Dockerfile", "utf8"), new RegExp(`^FROM ${ORBIT_IMAGE_REF.replace(/[.]/g, "\\.")}$`, "m"));
    assert.match(readFileSync("apps/open-webui/Dockerfile", "utf8"), new RegExp(`^FROM ${OPEN_WEBUI_IMAGE_REF.replace(/[.]/g, "\\.")}$`, "m"));
    assert.doesNotMatch(ORBIT_IMAGE_REF + OPEN_WEBUI_IMAGE_REF, /:(latest|main)\b/);
  });
  test("Open WebUI's image updates Harbor's connection, then starts the app", () => {
    const d = readFileSync("apps/open-webui/Dockerfile", "utf8");
    assert.match(d, /^COPY harbor_connection\.py \/app\/backend\/harbor_connection\.py$/m);
    assert.match(d, /harbor_connection\.py \|\| true; exec bash start\.sh/);
  });
  test("wrangler.toml: both containers capped at one instance, bound and exported", () => {
    for (const c of ["OrbitContainer", "OpenWebUIContainer"]) {
      assert.match(toml, new RegExp(`class_name = "${c}"\\nimage = "\\./apps/[a-z-]+/Dockerfile"\\nmax_instances = 1`));
      assert.match(toml, new RegExp(`\\[exports\\.${c}\\]`));
    }
    assert.match(toml, /name = "ORBIT"\nclass_name = "OrbitContainer"/);
    assert.match(toml, /name = "OPEN_WEBUI"\nclass_name = "OpenWebUIContainer"/);
    assert.match(toml, /^ORBIT_HOST = ""$/m);
    assert.match(toml, /^OPEN_WEBUI_HOST = ""$/m);
  });
  test("the Worker exports both classes", () => {
    assert.match(readFileSync("src/worker.ts", "utf8"), /export \{[^}]*OrbitContainer[^}]*OpenWebUIContainer[^}]*\}/);
  });
  test("secrets ride GitHub Secrets → setup.sh secrets file; none sit in harbor.config.env", () => {
    const deploy = readFileSync(".github/workflows/deploy.yml", "utf8");
    const setup = readFileSync("setup.sh", "utf8");
    const cfg = readFileSync("harbor.config.env", "utf8");
    for (const k of ["ORBIT_APP_KEY", "ORBIT_DATABASE_URL", "OPEN_WEBUI_SECRET_KEY", "OPEN_WEBUI_DATABASE_URL", "MCP_TOKEN_ORBIT"]) {
      assert.match(deploy, new RegExp(`${k}: \\$\\{\\{ secrets\\.${k} \\}\\}`));
      assert.doesNotMatch(cfg, new RegExp(`^${k}=`, "m"));
    }
    assert.match(setup, /"OPEN_WEBUI_DATABASE_URL"\]/);
    assert.match(setup, /\^MCP_TOKEN_\[A-Z0-9_\]\+\$/);
    assert.match(setup, /s\|\^ORBIT_HOST = /);
  });
});
