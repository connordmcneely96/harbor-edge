// Agents (runway 302 / 649T): who is working, on what, step by step, and a box to send a follow-up. Reads GET
// <org host>/api/v1/agents (people only). The steps are the builder's own checklist on GitHub; nothing here is estimated.
// Every word from GitHub goes in as text, never as HTML.

import { mintSession } from "./session.js";
import { el } from "./progress.js";
import { buzz } from "./pwa.js";
import { createBuilders } from "./builders.js";

const NAME = { claude: "Claude", "grok-chief": "Chief of Staff, Grok", "gemini-agent": "Gemini", antigravity: "Antigravity" };
const STATE = { working: ["Working", ""], quiet: ["No word", "blocked"], blocked: ["Needs you", "blocked"], failed: ["Failed", "fail"], done: ["Finished", "merged"] };
const CREW = { working: ["Working", ""], asked: ["Asked", "open"], quiet: ["No answer", "blocked"], ready: ["Ready", "closed"], unseen: ["On its own", "closed"] };
const TRY = { worked: ["Merged", "merged"], failed: ["Failed", "fail"], blocked: ["Stopped", "blocked"] };

/** "just now", "4 min", "3 h", "2 d". */
export function span(ms) { const m = Math.floor(Math.max(0, ms) / 60_000); return m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`; }
/** How far a run is, in words: the step it is on. A run with no checklist yet says so. */
export function stepLine(r) {
  if (r.state === "quiet") return "It stopped reporting. The run may have ended without saying so.";
  const all = r.steps ?? [], next = all.find((s) => !s.done);
  if (!all.length) return r.state === "working" ? (r.title ? "Reading the task" : "Private: its steps stay in its own thread") : r.state === "failed" ? "The run ended with an error" : r.state === "blocked" ? "It stopped with a question" : "";
  if (r.state !== "working") return `${all.filter((s) => s.done).length} of ${all.length} steps ticked off`;
  return next ? next.text : "Finishing up";
}
/** How often to look again: quickly while someone works, slowly when nobody does. */
export const every = (d) => (d?.runs?.some((r) => r.state === "working") ? 12_000 : 40_000);
/** Budget per agent from the Bridge's spend block (this ISO week): name, percent used (bar capped at 100), words. */
export function budgetRows(spend) {
  const m = (n) => `$${Number(n ?? 0).toFixed(2)}`;
  return Object.entries(spend?.perAgent ?? {}).map(([name, s]) => {
    const pct = s.cap > 0 ? Math.round((100 * s.usd) / s.cap) : 0;
    return { name, pct, bar: Math.min(100, pct), level: pct >= 100 ? "fail" : pct >= 80 ? "blocked" : "", text: `${m(s.usd)} of ${m(s.cap)}`, calls: `${s.calls ?? 0} calls` };
  });
}
/**
 * Each agent's trust level in words (runway 89, part 2). Three different answers stay different: `undefined` = this Harbor does not
 * send levels yet (nothing is shown), `null` = they could not be read, a row with state "none" = never set.
 */
export function trustLines(trust) {
  if (trust === undefined) return null;
  if (trust === null) return [{ name: "", text: "Harbor can't read the levels right now.", meta: [] }];
  if (!Array.isArray(trust) || !trust.length) return [{ name: "", text: "No agents are on record.", meta: [] }];
  const when = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? `since ${new Date(t).toISOString().slice(0, 10)}` : "since a date that can't be read"; };
  return trust.filter((t) => t && typeof t === "object").map((t) => ({
    name: String(t.name ?? ""),
    text: t.state === "unreadable" ? "Level can't be read" : `Level ${t.level}: ${t.words}`,
    meta: t.state === "set" ? [when(t.since), `set by ${t.who}`] : t.state === "none" ? ["Never set by anyone"] : [],
  }));
}
/**
 * The waiting list in words. `undefined` = not sent (null result: nothing shown); `null` = could not be read; `rows` empty = read, nothing waits.
 * Every word is plain text; the title is null for a private task.
 */
export function waitingLines(w) {
  if (w === undefined) return null;
  if (w === null || typeof w !== "object" || !Array.isArray(w.rows)) return [{ tag: "Unread", tagClass: "blocked", name: "Harbor could not read what is waiting.", meta: ["That is not the same as nothing waiting."] }];
  const out = w.rows.map((r) => ({ tag: /^Needs a person|^Could not read/.test(String(r.line)) ? "Needs a look" : "Waiting", tagClass: /^Needs a person|^Could not read/.test(String(r.line)) ? "blocked" : "open", name: r.title ?? "A private task", meta: [`${String(r.repo).split("/")[1] ?? r.repo} #${r.number}`, String(r.line)] }));
  for (const b of Array.isArray(w.blind) ? w.blind : []) out.push({ tag: "Unread", tagClass: "blocked", name: `Could not read ${String(b).split("/")[1] ?? b}.`, meta: ["So this list may be incomplete."] });
  return out.length ? out : [{ tag: "", tagClass: "", name: "Nothing is waiting.", meta: ["Every open train issue has started."] }];
}
/**
 * The four jobs and who does each today (runway 138, part 2). `undefined` = this Harbor does not send them (nothing shown),
 * `null` or anything unreadable = could not read, a job with no one = "nobody yet". Words only; the charter is a link.
 */
export function jobLines(jobs) {
  if (jobs === undefined) return null;
  if (!Array.isArray(jobs)) return [{ name: "Could not read the jobs.", meta: ["That is not the same as no jobs."] }];
  return jobs.filter((j) => j && typeof j.title === "string").map((j) => ({ name: j.title, meta: [typeof j.who === "string" && j.who ? j.who : "nobody yet", "charter"], href: typeof j.charter === "string" && /^docs\/charters\/[\w.-]+\.md$/.test(j.charter) ? j.charter : null }));
}
/**
 * "Not on the plan" (runway 135, part 2): agents that acted in the last 7 days and are not on the roster. Three answers stay
 * different: `undefined` = this Harbor does not send it (nothing shown), "could not read", and "none found".
 */
export function planLines(p) {
  if (p === undefined) return null;
  if (!p || typeof p !== "object" || (p.state !== "ok" && p.state !== "could not read")) return [{ name: "Could not read", meta: ["Harbor could not read who has been working."] }];
  if (p.state === "could not read") return [{ name: "Could not read", meta: [typeof p.reason === "string" && p.reason ? p.reason : "Harbor could not read who has been working."] }];
  const part = Array.isArray(p.sourcesFailed) && p.sourcesFailed.length ? [`Could not read: ${p.sourcesFailed.join(", ")}.`] : [];
  const found = (Array.isArray(p.found) ? p.found : []).filter((f) => f && typeof f.agentId === "string");
  if (!found.length) return [{ name: "None found", meta: ["Nobody outside the plan acted in the last 7 days.", ...part] }, ];
  return [...found.map((f) => ({ name: f.agentId, meta: [`First seen: ${f.firstWhere}`, Number.isFinite(f.firstAt) ? `${span(Date.now() - f.firstAt)} ago` : "time not on record"] })), ...(part.length ? [{ name: "Partly read", meta: part }] : [])];
}
/**
 * The agent's own progress note for the sheet (runway 205, part 2): goal, done with links, not done, next. Three answers stay
 * apart: no note on record, a note that could not be read, and a note that is hidden because its Space is private.
 * "done" with no link is already under not done (Harbor moved it). Returns null when there is nothing to say.
 */
export function noteView(note) {
  if (!note || typeof note !== "object") return null;
  if (note.state === "none") return { empty: "No note from the agent yet." };
  if (note.state === "private") return { empty: "Private: its note stays in its own thread." };
  if (note.state !== "found") return { empty: "Harbor could not read the agent's note." };
  const done = note.done === "not given" ? null : Array.isArray(note.done) ? note.done.map((d) => ({ what: String(d?.what ?? ""), evidence: String(d?.evidence ?? "") })) : null;
  return {
    goal: String(note.goal ?? ""), next: String(note.next ?? ""),
    done: done ?? "not given", notDone: note.notDone === "not given" ? "not given" : Array.isArray(note.notDone) ? note.notDone.map(String) : "not given",
  };
}
/** The first web link in a piece of evidence, or null. Only http(s) ever becomes a link. */
export function evidenceLink(text) {
  const m = /https?:\/\/[^\s"'<>`]+/i.exec(String(text ?? "")); if (!m) return null;
  try { const u = new URL(m[0]); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; }
}
/** Review advice on the card, as plain rows: "claim: verdict". Nothing here can approve or merge anything. */
export function adviceRows(advice) {
  if (!advice || advice.state === "none") return [];
  if (advice.state === "private") return [];
  if (advice.state !== "found") return [{ text: "Harbor could not read the review.", source: null }];
  const rows = (advice.entries ?? []).map((e) => ({ text: `${e.claim}: ${e.verdict}${e.correction && e.correction !== "not given" ? `. Fix: ${e.correction}` : ""}`, source: e.source && e.source !== "not given" ? e.source : null }));
  if (advice.dropped > 0) rows.push({ text: `${advice.dropped} ${advice.dropped === 1 ? "claim was" : "claims were"} left out: "does not hold" with no source.`, source: null });
  return rows;
}
function noteBox(x) {
  const box = el("div", "run-note"), v = noteView(x.note);
  if (v) {
    box.append(el("h3", "", "Agent's note"));
    if (v.empty) box.append(el("p", "hint", v.empty));
    else {
      const sec = (label, body) => { box.append(el("p", "hint", label), body); };
      const text = (t) => el("p", "", t);
      sec("Goal", text(v.goal));
      const doneList = el("ul", "steps");
      if (v.done === "not given") doneList.append(el("li", "", "Not given"));
      else if (!v.done.length) doneList.append(el("li", "", "Nothing yet"));
      else for (const d of v.done) {
        const li = el("li", "done"), href = evidenceLink(d.evidence);
        li.append(el("span", "", d.what + " "));
        if (href) { const a = el("a", "", "link"); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; li.append(a); } else li.append(el("code", "", d.evidence));
        doneList.append(li);
      }
      sec("Done", doneList);
      const nd = el("ul", "steps");
      if (v.notDone === "not given") nd.append(el("li", "", "Not given")); else if (!v.notDone.length) nd.append(el("li", "", "Nothing")); else for (const t of v.notDone) nd.append(el("li", "", t));
      sec("Not done", nd);
      sec("Next", text(v.next));
    }
  }
  const adv = adviceRows(x.advice);
  if (adv.length) {
    box.append(el("h3", "", "Review advice"), el("p", "hint", "Advice only. It does not approve or merge anything."));
    const ul = el("ul", "steps");
    for (const r of adv) { const li = el("li", "", r.text); const h = r.source && evidenceLink(r.source); if (h) { const a = el("a", "", " source"); a.href = h; a.target = "_blank"; a.rel = "noopener noreferrer"; li.append(a); } else if (r.source) li.append(el("span", "", ` (${r.source})`)); ul.append(li); }
    box.append(ul);
  }
  return box;
}
const title = (r) => r.title ?? "A private task";
const place = (r) => `${r.repo.split("/")[1]} #${r.number}`;

function steps(r) {
  const list = el("ol", "steps"); let on = r.state === "working";
  for (const s of r.steps ?? []) {
    const li = el("li", s.done ? "done" : on ? "now" : ""), word = s.done ? "Done: " : on ? "Now: " : "To do: ";
    if (!s.done) on = false;
    li.append(el("span", "sr", word), el("span", "", s.text)); list.append(li);
  }
  return list;
}
function meter(r) {
  const n = r.steps?.length ?? 0, done = r.steps?.filter((s) => s.done).length ?? 0, b = el("div", "ticks");
  b.setAttribute("role", "img"); b.setAttribute("aria-label", `${done} of ${n} steps done`);
  for (let i = 0; i < n; i++) b.append(el("i", i < done ? "on" : ""));
  return b;
}
function line(cls, { tag, tagClass, name, meta, run, href }) {
  const li = el("li"), x = el(run ? "button" : href ? "a" : "div", `row ${cls}`), m = el("span", "meta");
  if (run) { x.type = "button"; x.addEventListener("click", run); }
  if (href) { x.href = href; x.target = "_blank"; x.rel = "noopener noreferrer"; }
  for (const p of meta.filter(Boolean)) m.append(el("span", "", p));
  x.append(el("span", `tag ${tagClass}`, tag), el("span", "title", name), m); li.append(x); return li;
}

/** Runs per agent this week (src/usage-week.ts): "7 runs, 5 merged" and "4 before". Nothing when there were none. */
export function usageRows(usage) {
  const n = (v, w) => `${v} ${w}${v === 1 ? "" : "s"}`;
  return (Array.isArray(usage) ? usage : []).filter((u) => u && (u.runs > 0 || u.before > 0)).map((u) => ({
    name: u.agent === "unknown" ? "Not on record" : `${u.agent[0].toUpperCase()}${u.agent.slice(1)}`,
    text: `${n(u.runs, "run")}, ${u.merged} merged`, before: `${u.before} before`,
  }));
}

/** Runway 29c, part 2: words for the loadout sheet. Three answers stay apart: not on record, could not read, and a real set. */
export function loadoutLines(a) {
  if (!a || typeof a !== "object") return [{ label: "Set", text: "Harbor could not read this agent's set.", tone: "blocked" }];
  const paid = (p) => (p.payerText === "unknown payer" ? "who pays is not on record" : `paid by ${p.payerText}`);
  const one = (p) => (p ? `${p.name} (${p.statusText.toLowerCase()}, ${paid(p)})` : "not on record");
  const many = (l) => (Array.isArray(l) && l.length ? l.map(one).join("; ") : "none");
  if (a.record === "could-not-read") return [{ label: "Set", text: "Harbor could not read this agent's set. That is not the same as none.", tone: "blocked" }, { label: "Who pays", text: "could not read", tone: "blocked" }];
  if (a.record !== "on-record") return [{ label: "Set", text: "Not on record. Harbor does not know what this agent runs on.", tone: "" }, { label: "Who pays", text: "not on record", tone: "" }];
  return [{ label: "Model", text: one(a.model), tone: "" }, { label: "Runtime", text: one(a.harness), tone: "" }, { label: "Skills", text: many(a.skills), tone: "" }, { label: "Tools", text: many(a.tools), tone: "" }, { label: "Who pays", text: a.pays === "unknown payer" ? "not on record" : String(a.pays), tone: "" }];
}
/** A part's row on the sheet: grey with its reason, or tappable. A costly one always says a person decides. */
export function partLine(p) {
  const base = `${p.name}: ${p.statusText}, paid by ${p.payerText}`;
  if (!p.pickable) return { text: `${base}. Not available: ${p.reason ?? "not allowed"}.`, grey: true };
  return { text: p.needsPerson ? `${base}. A person decides.` : base, grey: false };
}
/** A card's words. Never says it was applied. */
export function cardLines(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.reasons)) return ["Harbor could not read the answer. Nothing changed."];
  if (c.state === "refused") return [`Not offered: ${String(c.reasons[0] ?? "no reason given")}.`, "Nothing changed."];
  return [c.before, c.after, c.pays, ...(c.state === "needs-person" ? [`${c.reasons.join(". ")}`] : []), c.undo, String(c.note ?? "Nothing changes by itself.")].filter(Boolean);
}

export function createAgents({ api, apex, $, sheet, ask }) {
  let data = null, budget = null, open = false, timer = 0, busy = false, shown = null; // shown: the run in the sheet
  const builders = createBuilders({ api, apex, $, sheet }); // runway 320
  const send = async (path, body) => {
    const go = () => fetch(`${api}/api/v1/agents/${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let r = await go(); if (r.status === 401 && apex && (await mintSession(apex))) r = await go();
    const j = await r.json().catch(() => null); return { ok: r.ok && j?.ok !== false, text: j?.text ?? j?.error ?? `Harbor answered ${r.status}.`, link: j?.link ?? null };
  };
  const find = (k) => data?.runs?.find((r) => `${r.repo}#${r.number}` === k);

  function detail(r) {
    const box = el("div", "run"), key = `${r.repo}#${r.number}`, live = el("div", "run-live");
    let paint = (x) => {
      const tag = el("span", `tag ${STATE[x.state][1]}`, STATE[x.state][0]), top = el("div", "sp-top");
      top.append(el("p", "sp-name", title(x)), tag);
      const when = x.state === "working" ? `Started ${span(Date.now() - x.startedAt)} ago` : x.took ? `Took ${x.took}, ${span(Date.now() - x.updatedAt)} ago` : `Last word ${span(Date.now() - x.updatedAt)} ago`;
      live.replaceChildren(top, el("p", "hint", `Claude, ${place(x)}. ${when}.`), ...(x.steps?.length ? [steps(x)] : [el("p", "", stepLine(x))]), ...(() => { try { return [noteBox(x)]; } catch { return []; } })()); // the note never stops the steps
    };
    // The work log (runway 63): folded, and the same element on every repaint so an open fold stays open. Plain text only, never HTML.
    const fold = el("details", "run-log"), pre = el("pre", "", ""); pre.style.whiteSpace = "pre-wrap"; pre.style.overflowWrap = "anywhere"; pre.style.font = "inherit"; pre.style.margin = "8px 0";
    fold.append(el("summary", "", "What it planned and did"), pre);
    const paintLog = (x) => { fold.hidden = typeof x.log !== "string" || !x.log; pre.textContent = typeof x.log === "string" ? x.log : ""; };
    const paintAll = paint; paint = (x) => { paintAll(x); paintLog(x); };
    paint(r); box.append(live, fold);
    const links = el("div", "run-links");
    const link = (label, href, reader) => { const a = el("a", "btn-ghost", label); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; if (!reader) a.dataset.github = "1"; links.append(a); };
    if (r.pull) link(`Read pull request #${r.pull}`, `https://github.com/${r.repo}/pull/${r.pull}`, true);
    link("Open on GitHub", r.run ? `https://github.com/${r.repo}/actions/runs/${r.run}` : r.link);
    if (r.open) {
      const form = el("form", "compose"), area = el("textarea"), say = el("p", "hint", "Goes on GitHub as a comment, so keep it free of keys and private details."), go = el("button", "btn-signal", "Send follow-up");
      area.rows = 3; area.maxLength = 1500; area.placeholder = r.state === "blocked" ? "Answer its question" : "Tell it what to change or do next"; area.setAttribute("aria-label", "Follow-up for Claude"); go.type = "submit"; go.disabled = true; say.setAttribute("role", "status");
      const store = `harbor-say:${key}`; try { area.value = sessionStorage.getItem(store) ?? ""; } catch { /* storage off */ }
      const draw = () => { go.disabled = !area.value.trim(); }; draw();
      area.addEventListener("input", () => { draw(); try { sessionStorage.setItem(store, area.value); } catch { /* fine */ } });
      form.addEventListener("submit", async (e) => {
        e.preventDefault(); if (go.disabled) return; go.disabled = true; go.textContent = "Sending…";
        const a = await send("say", { repo: r.repo, number: r.number, text: area.value }).catch(() => ({ ok: false, text: "No connection. Your text is still here." }));
        go.textContent = "Send follow-up"; draw(); say.textContent = a.text;
        if (a.ok) { area.value = ""; draw(); try { sessionStorage.removeItem(store); } catch { /* fine */ } buzz(12); setTimeout(load, 4000); }
      });
      form.append(area, say, go); box.append(form);
    }
    if (r.state === "working" && r.run) {
      const stop = el("button", "btn-ghost run-stop", "Stop this run"), said = el("p", "hint"); stop.type = "button"; said.setAttribute("role", "status"); let sure = 0;
      stop.addEventListener("click", async () => {
        if (Date.now() - sure > 5000) { sure = Date.now(); stop.textContent = "Tap again to stop it"; setTimeout(() => { if (stop.textContent.startsWith("Tap")) stop.textContent = "Stop this run"; }, 5000); return; }
        stop.disabled = true; stop.textContent = "Stopping…";
        const a = await send("stop", { repo: r.repo, run: r.run }).catch(() => ({ ok: false, text: "No connection. It is still running." }));
        said.textContent = a.text; stop.disabled = a.ok; stop.textContent = a.ok ? "Stop sent" : "Stop this run"; if (a.ok) setTimeout(load, 4000);
      });
      links.append(stop); box.append(links, said);
    } else box.append(links);
    shown = { key, paint };
    sheet.open(place(r), box, { closed: () => { shown = null; } });
  }

  // The set-up sheet (runway 29c, part 2). Read-only: it shows a card and applies nothing. Every failure here stays on the sheet.
  async function getLoadout(query = "") {
    const get = () => fetch(`${api}/api/v1/loadout${query}`, { credentials: "include", headers: { accept: "application/json" } });
    let r = await get(); if (r.status === 401 && apex && (await mintSession(apex))) r = await get();
    if (!r.ok) throw new Error("no answer"); return r.json();
  }
  function setupSheet(id, name, then) {
    const box = el("div", "run loadout"), body = el("div", "loadout-body"), cardBox = el("div", "loadout-card"); cardBox.setAttribute("role", "status");
    const ask = el("button", "btn-ghost loadout-ask", `Ask ${name} something`); ask.type = "button"; ask.addEventListener("click", then);
    box.append(ask, body, cardBox, el("p", "hint", "Nothing here changes anything yet. A tap on a part shows a card; a person applies it somewhere else."));
    body.append(el("p", "hint", "Reading…"));
    sheet.open(`${name}: set-up`, box, {});
    (async () => {
      let j; try { j = await getLoadout(); } catch { body.replaceChildren(el("p", "hint", "Harbor could not read this. That is not the same as nothing set up.")); return; }
      if (!j?.ok) { body.replaceChildren(el("p", "hint", "Harbor could not read this. That is not the same as nothing set up.")); return; }
      const a = j.agents?.find((x) => x.id === id), kids = [];
      for (const l of loadoutLines(a)) { const row = el("p", l.tone ? `hint ${l.tone}` : ""); row.append(el("b", "", `${l.label}: `), document.createTextNode(l.text)); kids.push(row); }
      if (a?.why) kids.push(el("p", "hint", `Why it runs here: ${a.why}`));
      if (a?.record === "on-record" && Array.isArray(a.parts)) {
        for (const [kind, title] of [["model", "Models"], ["harness", "Runtimes"], ["skill", "Skills"], ["tool", "Tools"]]) {
          const mine = a.parts.filter((p) => p.kind === kind); if (!mine.length) continue;
          const d = el("details", "run-log"); d.append(el("summary", "", `${title} (${mine.length})`));
          for (const p of mine) {
            const l = partLine(p), b = el("button", `btn-ghost loadout-part${l.grey ? " grey" : ""}`, l.text); b.type = "button";
            if (l.grey) b.setAttribute("aria-disabled", "true");
            else b.addEventListener("click", async () => {
              const q = `?agent=${encodeURIComponent(id)}&${kind === "model" || kind === "harness" ? kind : kind === "skill" ? "addSkills" : "addTools"}=${encodeURIComponent(p.id)}`;
              cardBox.replaceChildren(el("p", "hint", "Reading…"));
              try { const c = await getLoadout(q); cardBox.replaceChildren(el("h3", "", "Card"), ...cardLines(c?.card).map((t) => el("p", "", t))); } catch { cardBox.replaceChildren(el("p", "hint", "Harbor could not build the card. Nothing changed.")); }
            });
            d.append(b);
          }
          kids.push(d);
        }
        if (j.toolsRead === false) kids.push(el("p", "hint blocked", "Harbor could not read the tool list. That is not the same as no tools."));
      }
      body.replaceChildren(...kids);
    })().catch(() => body.replaceChildren(el("p", "hint", "Harbor could not read this.")));
  }
  const openSetup = (id, name, then) => { try { setupSheet(id, name, then); } catch { then(); } }; // if this part throws, the old tap still works

  function drawPlan(p) {
    let wrap = $("agents-plan-wrap");
    if (!wrap) {
      const crewList = $("agents-crew")?.closest("section"); if (!crewList) return;
      wrap = el("section", "list"); wrap.id = "agents-plan-wrap"; wrap.setAttribute("aria-labelledby", "h-plan");
      const h = el("h2", "", "Not on the plan"), note = el("p", "hint", "Harbor only names them. It stops nobody."), ol = el("ol", "rows"); ol.id = "agents-plan";
      wrap.append(h, note, ol); crewList.after(wrap);
    }
    const lines = planLines(p); wrap.hidden = !lines;
    if (lines) $("agents-plan").replaceChildren(...lines.map((l) => line("", { tag: "", tagClass: "", name: l.name, meta: l.meta })));
  }
  function drawJobs(jobs) {
    let wrap = $("agents-jobs-wrap");
    if (!wrap) {
      const crewList = $("agents-crew")?.closest("section"); if (!crewList) return;
      wrap = el("section", "list"); wrap.id = "agents-jobs-wrap"; wrap.setAttribute("aria-labelledby", "h-jobs");
      const h = el("h2", "", "The four jobs"); h.id = "h-jobs"; const ol = el("ol", "rows"); ol.id = "agents-jobs"; wrap.append(h, ol); crewList.after(wrap);
    }
    const lines = jobLines(jobs); wrap.hidden = !lines;
    if (lines) $("agents-jobs").replaceChildren(...lines.map((l) => line("", { tag: "", tagClass: "", name: l.name, meta: l.meta, ...(l.href ? { href: `https://github.com/connordmcneely96/harbor-edge/blob/main/${l.href}` } : {}) })));
  }
  function drawTrust(trust) {
    let wrap = $("agents-trust-wrap");
    if (!wrap) {
      const crewList = $("agents-crew")?.closest("section"); if (!crewList) return;
      wrap = el("section", "list"); wrap.id = "agents-trust-wrap"; wrap.setAttribute("aria-labelledby", "h-trust");
      const h = el("h2", "", "How much each may do alone"); h.id = "h-trust";
      const note = el("p", "hint", "Shown and recorded only. For now a level does not stop or allow anything. Only a person can raise it."), ol = el("ol", "rows"); ol.id = "agents-trust";
      wrap.append(h, note, ol); crewList.after(wrap);
    }
    const lines = trustLines(trust); wrap.hidden = !lines;
    if (lines) $("agents-trust").replaceChildren(...lines.map((l) => { const li = line("", { tag: "", tagClass: "", name: l.name || l.text, meta: l.name ? [l.text, ...l.meta] : l.meta }); return li; }));
  }

  /**
   * Waiting builds and what each waits for (runway 134, part 2). `undefined` = this Harbor does not send it (nothing shown),
   * `null` = it could not be read (said so, never "nothing waits"), a list = what it read; a repo it could not read is named.
   */
  function drawWaiting(w) {
    let wrap = $("agents-waiting-wrap");
    if (!wrap) {
      const anchor = $("agents-after-wrap"); if (!anchor) return;
      wrap = el("section", "list"); wrap.id = "agents-waiting-wrap"; wrap.setAttribute("aria-labelledby", "h-waiting");
      const h = el("h2", "", "Waiting to start"); h.id = "h-waiting"; const ol = el("ol", "rows"); ol.id = "agents-waiting"; wrap.append(h, ol); anchor.after(wrap);
    }
    const lines = waitingLines(w); wrap.hidden = !lines;
    if (lines) $("agents-waiting").replaceChildren(...lines.map((l) => line("", { tag: l.tag, tagClass: l.tagClass, name: l.name, meta: l.meta })));
  }

  function draw({ stale = false } = {}) {
    const d = data, now = $("agents-now"), after = $("agents-after"), crew = $("agents-crew"), tries = $("agents-tries");
    if (!d) return;
    const working = d.runs.filter((r) => r.state === "working"), rest = d.runs.filter((r) => r.state !== "working");
    $("agents-n").textContent = String(working.length); $("agents-word").textContent = working.length === 1 ? "build running" : "builds running";
    $("agents-sub").textContent = d.paused ? `Harbor is paused by ${d.paused.by}. Runs already going keep going.` : working.length ? "Tap one to see its steps or tell it something." : "Ask an agent, or approve a card, and it shows here.";
    now.replaceChildren(...working.map((r) => {
      const c = el("button", "work"); c.type = "button"; c.addEventListener("click", () => detail(r));
      const foot = el("span", "work-foot"); foot.append(el("span", "", `Claude, ${place(r)}`), el("span", "", span(Date.now() - r.startedAt)));
      c.append(el("b", "work-name", title(r)), el("span", "work-step", stepLine(r))); if (r.steps?.length) c.append(meter(r)); c.append(foot); return c;
    }));
    after.replaceChildren(
      ...rest.map((r) => line("", { tag: STATE[r.state][0], tagClass: STATE[r.state][1], name: title(r), meta: [`Claude, ${place(r)}`, r.took ? `took ${r.took}` : "", `${span(Date.now() - r.updatedAt)} ago`], run: () => detail(r) })),
      ...d.held.map((h) => line("", { tag: "Handed over", tagClass: "open", name: h.title, meta: [`${h.engine[0].toUpperCase()}${h.engine.slice(1)}, ${place(h)}`, "works on its own side"], href: h.link })));
    $("agents-after-wrap").hidden = !after.children.length;
    crew.replaceChildren(...d.crew.map((a) => line("", { tag: CREW[a.state][0], tagClass: CREW[a.state][1], name: NAME[a.id] ?? a.names[0], meta: [a.line, a.reach], run: () => openSetup(a.id, NAME[a.id] ?? a.names[0], () => ask(a.names[0])) })), line("", { tag: "Own", tagClass: "closed", name: "LLD Agent", meta: ["Harbor's own answers", "Set-up"], run: () => openSetup("lld", "LLD Agent", () => ask("LLD Agent")) }));
    tries.replaceChildren(...d.tries.map((t) => line("", { tag: TRY[t.outcome]?.[0] ?? t.outcome, tagClass: TRY[t.outcome]?.[1] ?? "", name: t.title ?? `#${t.issue}`, meta: [`${t.agent[0].toUpperCase()}${t.agent.slice(1)}, #${t.issue}`, t.outcome === "worked" ? "" : t.why, `${span(Date.now() - t.at)} ago`] })));
    $("agents-tries-wrap").hidden = !d.tries.length;
    const rows = budgetRows(budget);
    const budgetLis = rows.map((b) => {
      const li = line("", { tag: `${b.pct}%`, tagClass: b.level, name: b.name, meta: [b.text, b.calls] }), bar = el("div", "ticks budget");
      bar.setAttribute("role", "img"); bar.setAttribute("aria-label", `${b.pct} percent of the weekly budget used`);
      bar.style.setProperty("--used", `${b.bar}%`); li.firstChild.append(bar); return li;
    });
    const use = usageRows(d.usage);
    const usageLis = use.map((u) => { const li = line("", { tag: "", tagClass: "", name: u.name, meta: [u.text] }); li.classList.add("usage"); li.firstChild.append(el("span", "usage-before", u.before)); return li; });
    $("agents-budget").replaceChildren(...budgetLis, ...usageLis);
    $("agents-budget-wrap").hidden = !rows.length && !use.length;
    try { drawWaiting(d.waiting); } catch { /* the waiting list never stops the rest of the screen */ }
    try { builders.draw(); builders.load(); } catch { /* the builders never stop the rest of the screen */ }
    try { drawJobs(d.jobs); } catch { /* the jobs never stop the rest of the screen */ }
    try { drawPlan(d.notOnPlan); } catch { /* naming never stops the rest of the screen */ }
    try { drawTrust(d.trust); } catch { /* the levels never stop the rest of the screen */ }
    $("agents-status").textContent = stale ? "Offline. This is how it stood when last read." : d.blind.length ? `Harbor can't read ${d.blind.join(" and ")} right now, so work there may be missing.` : "";
    const x = shown && find(shown.key); if (x) shown.paint(x); // the steps move; a half-typed follow-up stays
  }

  // The budget is beside the point of this screen: read apart, once a minute, so the live steps never wait for it.
  let spentAt = 0;
  function spend() {
    if (Date.now() - spentAt < 60_000) return;
    spentAt = Date.now();
    fetch(`${api}/api/v1/bridge`, { credentials: "include", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j?.spend) { budget = j.spend; if (open) draw(); } }).catch(() => {});
  }

  async function load() {
    clearTimeout(timer);
    if (busy) return;
    busy = true;
    try {
      const get = () => fetch(`${api}/api/v1/agents`, { credentials: "include", headers: { accept: "application/json" } });
      let r = await get(); if (r.status === 401 && apex && (await mintSession(apex))) r = await get();
      if (r.status === 401) { $("gate").hidden = false; $("agents-status").textContent = "Signed out"; return; }
      const j = r.ok ? await r.json() : null; if (!Array.isArray(j?.runs)) throw new Error("no answer");
      data = j; draw(); spend();
    } catch { if (data) draw({ stale: true }); else $("agents-status").textContent = "Can't reach Harbor. Trying again."; }
    finally { busy = false; if (open && !document.hidden) timer = setTimeout(load, every(data)); }
  }
  return {
    open() { open = true; draw(); load(); },
    close() { open = false; clearTimeout(timer); },
    init() { document.addEventListener("visibilitychange", () => { if (open && !document.hidden) load(); }); },
  };
}
