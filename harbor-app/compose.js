// Start something (runway 299 / 649Q): save an idea or a link for the intake, or ask an agent, from anywhere in the app or from
// Android's share sheet. It posts as the signed-in person, in the team's own Spaces, and keeps the draft until it is sent.

import { el } from "./progress.js";
import { agentsOf, composeBody } from "./chat.js";
import { rowboatFetch } from "./session.js";
import { buzz, toast } from "./pwa.js";
import { createTalk } from "./talk.js";
import { keepPlaces, readPlaces, sendOnce } from "./waiting.js";

const DRAFT = "harbor-draft";
const dot = (t) => (/[.!?]$/.test(String(t)) ? String(t) : `${t}.`);
/** Text handed over by another app's share button. */
export function sharedText(search) {
  const q = new URLSearchParams(search), parts = ["title", "text", "url"].map((k) => (q.get(k) ?? "").trim()).filter(Boolean);
  return [...new Set(parts)].filter((p, i, all) => !all.some((o, j) => j !== i && o !== p && o.includes(p))).join("\n").slice(0, 8000);
}
/** Where each kind goes: ideas to the inbox the intake reads, questions to the team space. */
export function placeFor(kind, spaces) {
  const find = (n) => (spaces ?? []).find((s) => s.kind !== "direct" && String(s.name).toLowerCase().replace(/^#/, "") === n);
  return kind === "idea" ? find("inbox") ?? null : find("team") ?? null;
}

export function createCompose({ api, apex, sheet, repos = () => [], waiting = null, who = () => null }) {
  const call = (path, init) => rowboatFetch({ api, apex }, path, init);
  let known = null;
  async function people() {
    if (known) return known;
    const [m, s] = await Promise.all([call("/v1/members"), call("/v1/spaces")].map((p) => p.then((r) => (r?.ok ? r.json() : null)).catch(() => null)));
    if (!m || !s) { // no signal: the places kept from the last good read, so an idea can still be written and is sent once later
      const kept = waiting && who() ? readPlaces(who()) : null;
      return kept ? { agents: kept.agents, spaces: [["inbox", kept.inbox], ["team", kept.team]].filter(([, id]) => id).map(([name, id]) => ({ id, name, kind: "channel" })), kept: true } : null;
    }
    known = { agents: agentsOf(m.members), spaces: s.spaces ?? [] };
    if (waiting && who()) keepPlaces(known, who());
    return known;
  }
  return {
    async open(text = "", name = "") { // name: the agent to ask, when a person tapped one
      let draft = ""; try { draft = localStorage.getItem(DRAFT) ?? ""; } catch { /* storage off */ }
      const box = el("form", "compose"), area = el("textarea"), kinds = el("div", "chips"), where = el("div", "chips"), say = el("p", "hint"), send = el("button", "btn-signal", "Save the idea");
      area.rows = 5; area.maxLength = 8000; area.placeholder = "An idea, a link, a question…"; area.setAttribute("aria-label", "What is it?"); area.value = text ? [draft, text].filter(Boolean).join("\n\n") : draft;
      send.type = "submit"; say.setAttribute("role", "status"); kinds.setAttribute("role", "group"); kinds.setAttribute("aria-label", "What should happen with it"); where.setAttribute("role", "group"); where.setAttribute("aria-label", "Where to build it");
      let to = null, info = null, busy = false, repo = null; // repo: null is "decide later"
      const chip = (label, who) => { const b = el("button", "chip", label); b.type = "button"; b.setAttribute("aria-pressed", String(to === who)); b.addEventListener("click", () => { to = who; draw(); }); return b; };
      const draw = () => {
        kinds.replaceChildren(chip("Save as an idea", null), ...(info?.agents ?? []).map((a) => chip(`Ask ${a.displayName}`, a.id)));
        const list = to ? [] : repos();
        where.hidden = !list.length;
        where.replaceChildren(...[null, ...list].map((r) => { const b = el("button", "chip", r ? `Build in ${r.name}` : "Decide later"); b.type = "button"; b.setAttribute("aria-pressed", String((repo?.id ?? null) === (r?.id ?? null))); b.addEventListener("click", () => { repo = r; draw(); }); return b; }));
        send.textContent = to ? "Send" : repo ? "Write the spec" : "Save the idea"; send.disabled = busy || !info || !area.value.trim();
        say.textContent = !info ? "Finding your team…" : to ? "Posts in #team, so everyone sees the answer." : repo ? `Harbor writes a spec in #team now. Nothing is built until someone approves it.${repo.open === false ? "" : " That repo is public, so an approved spec is too."}` : "Goes to #inbox. The next intake turns it into a card if it is worth building.";
      };
      const keep = () => { try { if (area.value.trim()) localStorage.setItem(DRAFT, area.value); else localStorage.removeItem(DRAFT); } catch { /* fine */ } };
      area.addEventListener("input", () => { keep(); draw(); });
      box.addEventListener("submit", async (e) => {
        e.preventDefault(); if (busy || !area.value.trim()) return;
        if (!to && repo) return aim();
        const place = placeFor(to ? "ask" : "idea", info?.spaces), who = info.agents.find((a) => a.id === to);
        if (!place) { say.textContent = `There is no ${to ? "#team" : "#inbox"} space you can post in.`; return; }
        busy = true; draw();
        const body = composeBody(who ? `@${who.displayName} ${area.value}` : area.value, info.agents);
        const words = body, r = waiting ? await sendOnce(waiting, { kind: to ? "message" : "idea", thread: place.id, text: words }) : await legacy(place, words);
        busy = false;
        if (r.state === "error" || r.state === "refused") { draw(); say.textContent = `${r.state === "refused" ? `Not sent: ${dot(r.reason)}` : `Not kept: ${dot(r.error)}`} Your text is still here.`; return; }
        try { localStorage.removeItem(DRAFT); } catch { /* fine */ }
        buzz(12); sheet.close();
        if (r.state === "waiting") { toast("Waiting to send. It goes once, when the signal is back."); return; }
        toast(who ? `Sent to ${who.displayName}.` : "Saved for the intake.", r.messageId ? { label: "Open", for: 6000, run: () => { location.hash = `#/chat/${place.id}/${r.messageId}`; } } : undefined);
      });
      async function legacy(place, words) { // no outbox given (an old caller): send straight, as before
        const r = await call(`/v1/spaces/${encodeURIComponent(place.id)}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: words, actingMode: "direct" }) }).catch(() => null);
        if (!r?.ok) return { state: "refused", reason: r ? `HTTP ${r.status}.` : "no connection or signed out." };
        return { state: "sent", messageId: (await r.json().catch(() => null))?.message?.id };
      }
      async function aim() {
        busy = true; draw();
        const r = await fetch(`${api}/api/v1/idea`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: area.value, repo: repo.id }) }).catch(() => null), a = await r?.json().catch(() => null);
        busy = false;
        if (!r?.ok) { draw(); say.textContent = a?.text ?? a?.error ?? (r ? `Not saved (HTTP ${r.status}). Your text is still here.` : "Not saved: no connection. Your text is still here."); return; }
        try { localStorage.removeItem(DRAFT); } catch { /* fine */ }
        buzz(12); sheet.close();
        toast(a.text ?? "Writing the spec.", a.link ? { label: "Open", for: 6000, run: () => { location.hash = a.link; } } : undefined);
      }
      const talk = createTalk({ api, area, say: (t) => { say.textContent = t; }, label: "Hold to talk" });
      box.append(area, talk.button, kinds, where, say, send); draw();
      sheet.open("New", box, { closed: () => talk.cancel() }); area.focus();
      info = await people(); if (!info) { say.textContent = "Can't read your team. Check the connection, or sign in through Rowboat."; return; }
      if (name) { to = info.agents.find((a) => new RegExp(`\\b${name}\\b`, "i").test(a.displayName))?.id ?? null; draw(); if (!to) say.textContent = `${name} isn't a member of your team yet. Add it under Agents.`; return; }
      draw();
    },
  };
}
