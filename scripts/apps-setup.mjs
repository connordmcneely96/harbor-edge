// 639F / 639G · Finishes setting up Orbit and Open WebUI, from GitHub Actions ("Set up Orbit and chat").
//
// For each app: its own database and its own database login in Harbor's Neon project, its keys, and (Orbit) the
// one-time owner link. The values are made here, go straight into the Harbor Worker's secrets, and are never
// printed, saved to a file or put in GitHub. A deploy keeps Worker secrets it is not given, so they stay.
//
// Safe to run again: a key that already exists is never replaced, because Orbit's saved secrets and Open WebUI's
// sign-ins depend on it. A missing one is made. Nothing is ever deleted.
//
// Usage: node scripts/apps-setup.mjs --app orbit|chat|both [--new-link]

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { channel, sendPrivately } from "./everyapp-setup.mjs";

const HERE = new URL("..", import.meta.url);
/** Orbit refuses a database with any other text order. Its own words: AGENTS.md at v0.6.0. */
const ORBIT_LOCALE = "TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C.UTF-8'";
export const APPS = {
  orbit: { label: "Orbit", db: "orbit", role: "orbit_app", url: "ORBIT_DATABASE_URL", key: "ORBIT_APP_KEY", create: ORBIT_LOCALE, minPg: 17, extensions: [] },
  chat: { label: "Open WebUI", db: "openwebui", role: "openwebui_app", url: "OPEN_WEBUI_DATABASE_URL", key: "OPEN_WEBUI_SECRET_KEY", create: "", minPg: 16, extensions: ["vector"] },
};

/** The address for one app: never the pooler (Orbit holds session locks), never Harbor's own database or login. */
export function appUrl(direct, app, password) {
  const u = new URL(direct);
  // Always encrypted, except for a test database on this machine that doesn't ask for it.
  const plain = (u.hostname === "127.0.0.1" || u.hostname === "localhost") && !u.searchParams.get("sslmode");
  const host = u.hostname.replace("-pooler.", ".");
  return `postgresql://${app.role}:${password}@${host}${u.port ? `:${u.port}` : ""}/${app.db}${plain ? "" : "?sslmode=require"}`;
}

export const adminUrl = (direct, db) => {
  const u = new URL(direct);
  u.hostname = u.hostname.replace("-pooler.", ".");
  if (db) u.pathname = `/${db}`;
  return u.toString();
};

/** Neon asks for a strong password; letters and digits only, so it needs no escaping anywhere. */
export const newPassword = () => `aA1${randomBytes(24).toString("hex")}`;

/** Makes the app's login and database if they are missing, and sets a new password. Returns the app's address. */
export async function prepareDatabase(connect, direct, app) {
  const password = newPassword();
  const admin = await connect(adminUrl(direct));
  try {
    const major = Math.floor(Number((await admin.query("SHOW server_version_num")).rows[0].server_version_num) / 10_000);
    if (major < app.minPg) throw new Error(`${app.label} needs Postgres ${app.minPg} or newer, and this Neon project runs ${major}. Nothing was changed.`);
    const db = (await admin.query("SELECT pg_get_userbyid(datdba) AS owner, datlocprovider::text AS provider FROM pg_database WHERE datname = $1", [app.db])).rows[0];
    if (db && db.owner !== app.role) throw new Error(`A database called "${app.db}" already exists and this set-up didn't make it. Nothing was changed.`);
    if (db && app.create && db.provider !== "b") throw new Error(`The "${app.db}" database has the wrong text order for ${app.label}. Nothing was changed.`);
    const role = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [app.role])).rows.length > 0;
    // Names are fixed above and the password is letters and digits: nothing here comes from outside.
    await admin.query(`${role ? "ALTER" : "CREATE"} ROLE ${app.role} WITH LOGIN PASSWORD '${password}'`);
    if (!db) {
      await admin.query(`GRANT ${app.role} TO CURRENT_USER`);
      await admin.query(`CREATE DATABASE ${app.db} OWNER ${app.role} ${app.create}`);
      await admin.query(`REVOKE ALL ON DATABASE ${app.db} FROM PUBLIC`);
    }
  } finally {
    await admin.end();
  }
  if (app.extensions.length) {
    const inside = await connect(adminUrl(direct, app.db));
    try {
      for (const e of app.extensions) await inside.query(`CREATE EXTENSION IF NOT EXISTS ${e}`);
    } finally {
      await inside.end();
    }
  }
  return appUrl(direct, app, password);
}

const orbitImage = () => readFileSync(new URL("apps/orbit/Dockerfile", HERE), "utf8").match(/^FROM (\S+)$/m)[1];

/**
 * Orbit's own commands: make its tables, then a new owner link. Orbit refuses the second without the first.
 * Answers with the link, or says there is an owner already.
 */
export function orbitOwnerLink({ url, key, origin }, run = runOrbit) {
  const vars = { ORBIT_ENV: "production", ORBIT_PUBLIC_ORIGIN: origin, ORBIT_TRUSTED_PROXIES: "127.0.0.1/32", ORBIT_APP_KEY: key, ORBIT_DATABASE_URL: url };
  // Orbit hides the password in its own errors; this hides it again, with the key. Its reason is on the "orbit: …" line.
  const why = (r) => {
    const text = `${r.stderr}\n${r.stdout}`.split(url).join("[database]").split(key).join("[key]").replace(/token=\S+/g, "token=[hidden]");
    return (text.match(/^orbit: (.+)$/m)?.[1] ?? text.trim().split("\n")[0] ?? "").slice(0, 300) || "no message";
  };
  const tables = run(["migrate", "run"], vars);
  if (tables.status !== 0) throw new Error(`Orbit couldn't make its tables: ${why(tables)}`);
  const r = run(["setup-token", "rotate"], vars);
  const link = r.stdout.match(/https:\/\/\S+\/setup\?token=\S+/)?.[0];
  if (link?.startsWith(`${origin}/`)) return { link };
  // 0.6.0 answers a link request with "session or token is invalid" once there is an owner: the link's row is gone.
  if (/setup (?:has already been completed|is (?:already )?complete)|session or token is invalid or expired/i.test(r.stdout + r.stderr)) return { done: true };
  throw new Error(`Orbit didn't give an owner link: ${why(r)}`);
}

function runOrbit(args, vars) {
  // Orbit refuses to start on any ORBIT_* name it doesn't know, so it sees only the ones given here.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ORBIT_"))), ...vars };
  // Names only on the command line; the values travel in the environment.
  const cmd = process.env.LOCAL_ORBIT ? [process.env.LOCAL_ORBIT, ...args] : ["docker", "run", "--rm", "--network", "host", ...Object.keys(vars).flatMap((k) => ["-e", k]), orbitImage(), ...args];
  const r = spawnSync(cmd[0], cmd.slice(1), { env, encoding: "utf8", timeout: 5 * 60_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: `${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
}

/** The Harbor Worker's secrets: names can be read, values can only be written. */
export function workerSecrets(env, send = fetch, worker = workerName()) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${worker}/secrets`;
  const headers = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" };
  return {
    async names() {
      const r = await send(base, { headers });
      const b = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(b?.result)) throw new Error(`Cloudflare didn't list the Worker's secrets (${r.status}). Nothing was changed.`);
      return new Set(b.result.map((s) => s.name));
    },
    async put(name, text) {
      const r = await send(base, { method: "PUT", headers, body: JSON.stringify({ name, text, type: "secret_text" }) });
      if (!r.ok) throw new Error(`Cloudflare didn't save ${name} (${r.status}). Run this again.`);
    },
  };
}

const workerName = () => readFileSync(new URL("wrangler.toml", HERE), "utf8").match(/^name = "([^"]+)"/m)[1];

/** Sets up one app. `deps` are the outside world, so a test can stand in for it. Returns one line for the summary. */
export async function setUp(name, { env, connect, secrets, orbit = orbitOwnerLink, send = sendPrivately, newLink = false, mask = () => {} }) {
  const app = APPS[name];
  const have = await secrets.names();
  const origin = `https://${name === "orbit" ? env.ORBIT_HOST || "orbit" : env.OPEN_WEBUI_HOST || "chat"}.${env.APEX_DOMAIN}`;
  const fresh = !have.has(app.url) || !have.has(app.key);
  if (fresh || (name === "orbit" && newLink)) {
    const url = await prepareDatabase(connect, env.NEON_DIRECT_URL, app);
    // Orbit wants base64 of exactly 32 bytes; Open WebUI takes any long string.
    const key = randomBytes(32).toString("base64");
    for (const v of [url, new URL(url).password, key]) mask(v);
    // The login's password has just changed. If Orbit already runs on it, the new one is saved whatever happens next.
    if (!fresh) await secrets.put(app.url, url);
    const first = name === "orbit" ? orbit({ url, key, origin }) : null;
    if (first?.link) mask(first.link);
    if (!have.has(app.key)) await secrets.put(app.key, key);
    if (fresh) await secrets.put(app.url, url);
    if (first?.link) {
      await send(env, `Orbit: create the owner account (works once):\n${first.link}`);
      return `🟢 **Orbit** is set up at ${origin}. The owner link went to your phone.`;
    }
    if (first?.done) return `🟢 **Orbit** at ${origin} already has an owner. Its database login was renewed.`;
  }
  if (name === "chat") {
    if (env.OPEN_WEBUI_AI_KEY?.trim() && !have.has("OPEN_WEBUI_AI_KEY")) await secrets.put("OPEN_WEBUI_AI_KEY", env.OPEN_WEBUI_AI_KEY.trim());
    else if (!have.has("OPEN_WEBUI_AI_KEY")) return `🟡 **Open WebUI** has its database and key. It still needs one thing from you: the GitHub secret OPEN_WEBUI_AI_KEY (a Cloudflare token with only Workers AI).`;
  }
  return fresh ? `🟢 **${app.label}** is set up at ${origin}.` : `⚪ **${app.label}** was already set up at ${origin}. Nothing was changed.`;
}

async function main() {
  const args = process.argv.slice(2);
  const pick = args[args.indexOf("--app") + 1];
  const list = pick === "both" ? ["orbit", "chat"] : Object.hasOwn(APPS, pick ?? "") ? [pick] : null;
  const fail = (m) => { console.error(`::error::${m}`); process.exit(1); };
  if (!args.includes("--app") || !list) fail("Pass --app orbit, chat or both");
  const missing = ["NEON_DIRECT_URL", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "APEX_DOMAIN"].filter((k) => !process.env[k]?.trim());
  if (missing.length) fail(`Missing: ${missing.join(", ")}`);
  if (list.includes("orbit") && !channel(process.env)) fail("Add TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (or NTFY_TOPIC) first. Orbit's owner link goes there, never into this log.");
  const { default: pg } = await import("pg");
  const connect = async (url) => { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; };
  const lines = [];
  let bad = false;
  for (const name of list) {
    try {
      lines.push(await setUp(name, { env: process.env, connect, secrets: workerSecrets(process.env), newLink: args.includes("--new-link"), mask: (v) => console.log(`::add-mask::${v}`) }));
    } catch (err) {
      bad = true; // the other app still gets its turn
      lines.push(`🔴 **${APPS[name].label}**: ${String(err?.message ?? err).replace(/postgres(?:ql)?:\/\/\S+/g, "[database]").slice(0, 400)}`);
    }
  }
  const text = `## Apps set-up\n${lines.map((l) => `- ${l}`).join("\n")}`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exit(bad ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
