// Settings (runway 300, 301): alerts for this device, Night or Day, and what this app is. One sheet, no tab.

import { el } from "./progress.js";
import { mintSession } from "./session.js";
import { buzz } from "./pwa.js";
import { bytesWords } from "./offline.js";

const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
/** Can this browser take alerts, and what stands in the way in plain words. */
export function pushBlock({ sw, push, permission }) {
  if (!sw || !push) return "This browser can't take alerts from Harbor. Install Harbor from Chrome to get them.";
  if (permission === "denied") return "Alerts are blocked for Harbor. Allow them in your phone's settings: Apps, Harbor, Notifications.";
  return null;
}

export function createSettings({ api, apex, sheet, info }) {
  const url = `${api}/api/v1/push`;
  async function ask(init) {
    const go = () => fetch(url, { credentials: "include", ...init, headers: { accept: "application/json", ...(init ? { "content-type": "application/json" } : {}) } });
    let r = await go(); if (r.status === 401 && apex && (await mintSession(apex))) r = await go();
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || (r.status === 401 ? "Signed out. Sign in through Rowboat, then come back." : `Refused (HTTP ${r.status}).`)); return j;
  }
  const post = (body) => ask({ method: "POST", body: JSON.stringify(body) });
  /** The team's rule for "done". Reading it uses the Bridge's own numbers; null = couldn't read. */
  async function doneRule(set) {
    const go = () => fetch(`${api}/api/v1/sprints/${set ? "approve" : "progress"}`, { credentials: "include", headers: { accept: "application/json", ...(set ? { "content-type": "application/json" } : {}) }, ...(set ? { method: "POST", body: JSON.stringify({ action: "rule", rule: set }) } : {}) });
    let r = await go(); if (r.status === 401 && apex && (await mintSession(apex))) r = await go();
    const j = await r.json().catch(() => ({})); if (!r.ok || (set && j.ok !== true)) throw new Error(j.text || j.error || (r.status === 401 ? "Signed out. Sign in through Rowboat, then come back." : `Refused (HTTP ${r.status}).`)); return j;
  }
  const mine = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();

  async function turnOn() {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("The phone said no. You can allow alerts in its settings and try again.");
    const { key } = await ask(), reg = await navigator.serviceWorker.ready, had = await reg.pushManager.getSubscription();
    if (had) await had.unsubscribe(); // a clean start: an old one may belong to an old key
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    try { return (await post({ on: sub.toJSON() })).text; } catch (e) { await sub.unsubscribe().catch(() => {}); throw e; }
  }
  async function turnOff() { const sub = await mine(); if (!sub) return "Alerts are off for this device."; const { endpoint } = sub; await sub.unsubscribe(); return (await post({ off: endpoint })).text; }

  return {
    open() {
      const box = el("div", "settings");
      const row = (name, why, control) => { const r = el("div", "set-row"), t = el("div"); t.append(el("b", "", name), why); r.append(t, control); return r; };

      const why = el("span", "", "Only what needs you rings. The rest comes once, at six in the evening."), sw = el("button", "switch"); sw.type = "button"; sw.setAttribute("role", "switch"); sw.setAttribute("aria-label", "Alerts on this device"); sw.setAttribute("aria-checked", "false");
      const block = pushBlock({ sw: "serviceWorker" in navigator, push: "PushManager" in window && "Notification" in window, permission: globalThis.Notification?.permission });
      if (block) { sw.disabled = true; why.textContent = block; } else mine().then((s) => sw.setAttribute("aria-checked", String(!!s && Notification.permission === "granted"))).then(() => tryRow()).catch(() => {});
      sw.addEventListener("click", async () => {
        if (sw.getAttribute("aria-busy") === "true") return;
        const on = sw.getAttribute("aria-checked") !== "true"; sw.setAttribute("aria-busy", "true"); sw.setAttribute("aria-checked", String(on)); buzz(10);
        try { why.textContent = await (on ? turnOn() : turnOff()); } catch (e) { sw.setAttribute("aria-checked", String(!on)); why.textContent = e instanceof TypeError ? "No connection. Nothing changed." : e.message; }
        sw.setAttribute("aria-busy", "false"); tryRow();
      });
      const test = el("button", "btn-ghost", "Send a test"), heard = el("span", "", "Should show on this phone within seconds."), testRow = row("Test alert", heard, test); test.type = "button"; heard.setAttribute("role", "status"); testRow.hidden = true;
      const tryRow = () => { testRow.hidden = sw.getAttribute("aria-checked") !== "true"; quietRead(); };
      test.addEventListener("click", async () => {
        test.disabled = true; heard.textContent = "Sending…";
        try { const sub = await mine(); heard.textContent = sub ? (await post({ test: sub.endpoint })).text : "This device isn't signed up. Turn the switch off and on."; } catch (e) { heard.textContent = e instanceof TypeError ? "No connection." : e.message; }
        test.disabled = false;
      });
      // Quiet hours: yours, on every device. Harbor's own alerts wait and arrive together; Telegram keeps its own rules.
      const quiet = el("button", "switch"), times = el("div", "quiet-times"), said = el("span", "", "Alerts wait, then arrive as one."), quietRow = row("Quiet hours", said, quiet), from = el("input"), to = el("input");
      quiet.type = "button"; quiet.setAttribute("role", "switch"); quiet.setAttribute("aria-label", "Quiet hours"); quiet.setAttribute("aria-checked", "false"); said.setAttribute("role", "status"); quietRow.hidden = true; times.hidden = true;
      const mins = (v) => { const m = /^(\d\d):(\d\d)$/.exec(v); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; }, hm = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
      for (const [i, name, v] of [[from, "From", "22:00"], [to, "Until", "07:00"]]) { i.type = "time"; i.value = v; const l = el("label", "", name); l.append(i); times.append(l); }
      const save = async (on) => {
        const was = quiet.getAttribute("aria-checked"); quiet.setAttribute("aria-checked", String(on)); times.hidden = !on;
        if (Number.isNaN(mins(from.value)) || Number.isNaN(mins(to.value))) { said.textContent = "Fill in both times."; return; }
        try { said.textContent = (await post({ quiet: { on, from: mins(from.value), to: mins(to.value), tz: Intl.DateTimeFormat().resolvedOptions().timeZone } })).text; } catch (e) { quiet.setAttribute("aria-checked", was); times.hidden = was !== "true"; said.textContent = e instanceof TypeError ? "No connection. Nothing changed." : e.message; }
      };
      quiet.addEventListener("click", () => { buzz(10); save(quiet.getAttribute("aria-checked") !== "true"); });
      for (const i of [from, to]) i.addEventListener("change", () => save(true));
      // Focus: two quiet hours from now, on every device of yours.
      const focus = el("button", "btn-ghost", "Start"), calm = el("span", "", "For when you need two hours."), focusRow = row("Quiet for two hours", calm, focus); let until = 0; focus.type = "button"; calm.setAttribute("role", "status"); focusRow.hidden = true;
      const focusDraw = () => { const on = until > Date.now(); focus.textContent = on ? "End" : "Start"; calm.textContent = on ? `Quiet until ${new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. What comes in waits.` : "For when you need two hours."; };
      focus.addEventListener("click", async () => { focus.disabled = true; buzz(10); try { until = (await post({ focus: until > Date.now() ? 0 : 120 })).until ?? 0; focusDraw(); } catch (e) { calm.textContent = e instanceof TypeError ? "No connection. Nothing changed." : e.message; } focus.disabled = false; });
      let asked = false;
      const quietRead = () => { quietRow.hidden = focusRow.hidden = sw.getAttribute("aria-checked") !== "true"; times.hidden = quietRow.hidden || quiet.getAttribute("aria-checked") !== "true"; if (quietRow.hidden || asked) return; asked = true; ask().then(({ quiet: q, focus: f }) => { until = f || 0; focusDraw(); if (!q) return; from.value = hm(q.from); to.value = hm(q.to); quiet.setAttribute("aria-checked", String(q.on)); times.hidden = !q.on; }).catch(() => { asked = false; }); };
      box.append(row("Alerts on this device", why, sw), testRow, focusRow, quietRow, times);

      const look = el("div", "seg"); look.setAttribute("role", "group"); look.setAttribute("aria-label", "Look");
      for (const [v, n] of [["dark", "Night"], ["light", "Day"], ["system", "Auto"]]) {
        const b = el("button", "", n); b.type = "button"; b.setAttribute("aria-pressed", String(window.HARBOR_THEME.read() === v));
        b.addEventListener("click", () => { window.HARBOR_THEME.set(v); buzz(8); for (const x of look.children) x.setAttribute("aria-pressed", String(x === b)); info.themed?.(); });
        look.append(b);
      }
      box.append(row("Look", el("span", "", "Auto follows your phone's setting."), look));
      const text = el("div", "seg"); text.setAttribute("role", "group"); text.setAttribute("aria-label", "Text size");
      for (const [v, name] of [["", "Phone"], ["big", "Big"], ["biggest", "Biggest"]]) {
        const b = el("button", "", name); b.type = "button"; b.setAttribute("aria-pressed", String((window.HARBOR_TEXT?.read() ?? "") === v));
        b.addEventListener("click", () => { window.HARBOR_TEXT?.set(v); buzz(10); for (const x of text.children) x.setAttribute("aria-pressed", String(x === b)); }); text.append(b);
      }
      box.append(row("Text size", el("span", "", "Harbor follows your phone. Add to it here."), text));

      // Sprints turn done by themselves once live, or a person checks each one (Connor, 30 Dec). One setting for the whole team.
      const done = el("button", "switch"), doneWhy = el("span", "", "Reading…"); done.type = "button"; done.disabled = true; done.setAttribute("role", "switch"); done.setAttribute("aria-label", "Mark sprints done by themselves"); done.setAttribute("aria-checked", "false"); doneWhy.setAttribute("role", "status");
      const doneText = (on) => (on ? "On for the whole team. A sprint is done once it is merged and live." : "Off for the whole team. You open a sprint and tap I saw it work.");
      doneRule().then((p) => { if (p.rule !== "live" && p.rule !== "person") throw new Error("Not read"); done.setAttribute("aria-checked", String(p.rule === "live")); done.disabled = false; doneWhy.textContent = doneText(p.rule === "live"); }).catch(() => { doneWhy.textContent = "Couldn't read this setting. Open Settings again in a moment."; });
      done.addEventListener("click", async () => {
        if (done.getAttribute("aria-busy") === "true") return;
        const on = done.getAttribute("aria-checked") !== "true"; done.setAttribute("aria-busy", "true"); done.setAttribute("aria-checked", String(on)); buzz(10);
        try { await doneRule(on ? "live" : "person"); doneWhy.textContent = doneText(on); info.changed?.(); } catch (e) { done.setAttribute("aria-checked", String(!on)); doneWhy.textContent = e instanceof TypeError ? "No connection. Nothing changed." : e.message; }
        done.setAttribute("aria-busy", "false");
      });
      box.append(row("Mark sprints done by themselves", doneWhy, done));

      // Night shift (runway 284): work marked `night` runs inside these hours. One setting for the whole team; off stops it at once.
      const night = el("button", "switch"), nightWhy = el("span", "", "Reading…"), nightTimes = el("div", "quiet-times"), nFrom = el("input"), nTo = el("input");
      night.type = "button"; night.disabled = true; night.setAttribute("role", "switch"); night.setAttribute("aria-label", "Night shift"); night.setAttribute("aria-checked", "false"); nightWhy.setAttribute("role", "status"); nightTimes.hidden = true;
      for (const [i, name, v] of [[nFrom, "From", "22:30"], [nTo, "Until", "06:30"]]) { i.type = "time"; i.value = v; const l = el("label", "", name); l.append(i); i.setAttribute("aria-label", `Night shift ${name.toLowerCase()}, Texas time`); nightTimes.append(l); }
      const nightText = (on) => (on ? "On for the whole team, Texas time. Turn it off to stop night work at once." : "Off. Work marked night waits.");
      doneRule().then((p) => { if (!p.night) throw new Error("Not read"); if (Number.isInteger(p.night.from)) { nFrom.value = hm(p.night.from); nTo.value = hm(p.night.to); } night.setAttribute("aria-checked", String(p.night.on)); night.disabled = false; nightTimes.hidden = !p.night.on; nightWhy.textContent = nightText(p.night.on); }).catch(() => { nightWhy.textContent = "Couldn't read this setting. Open Settings again to retry."; });
      const nightSave = async (on) => {
        const was = night.getAttribute("aria-checked"); if (night.getAttribute("aria-busy") === "true") return;
        const from = mins(nFrom.value), to = mins(nTo.value); if (on && (Number.isNaN(from) || Number.isNaN(to) || from === to)) { nightWhy.textContent = "Fill in two different times."; return; }
        night.setAttribute("aria-busy", "true"); night.setAttribute("aria-checked", String(on)); nightWhy.textContent = on ? "Saving…" : "Stopping…";
        try {
          const r = await fetch(`${api}/api/v1/sprints/approve`, { method: "POST", credentials: "include", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(on ? { action: "night", on, from, to } : { action: "night", on }) });
          const j = await r.json().catch(() => ({})); if (!r.ok || j.ok !== true) throw new Error(j.text || j.error || `Refused (HTTP ${r.status}).`);
          nightWhy.textContent = typeof j.text === "string" ? j.text.replace(/[*`]/g, "") : nightText(on); nightTimes.hidden = !on;
        } catch (e) { night.setAttribute("aria-checked", was); nightWhy.textContent = e instanceof TypeError ? "No connection. Nothing changed." : e.message; }
        night.setAttribute("aria-busy", "false");
      };
      night.addEventListener("click", () => { buzz(10); nightSave(night.getAttribute("aria-checked") !== "true"); });
      for (const i of [nFrom, nTo]) i.addEventListener("change", () => nightSave(true));
      box.append(row("Night shift", nightWhy, night), nightTimes);

      const links = el("div", "rows"), go = (text, href) => { const a = el("a", "find-row", text); a.href = href; a.addEventListener("click", () => sheet.close()); links.append(a); };
      go("Tools and AI models", "#/catalog"); go("Rowboat's own settings and members", `#/r/${info.org}`); go("Rowboat classic", `/${info.org}?classic`);
      // Saved on this phone (runway 310): how much is kept for reading with no signal, and one button to delete all of it.
      const off = info.offline;
      if (off) {
        const said = el("span", "", "Reading…"), del = el("button", "btn-ghost", "Delete what is saved here"); del.type = "button"; said.setAttribute("role", "status");
        const count = async () => { const u = await off.usage(); said.textContent = u.state !== "saved" ? "Could not read what is saved here." : u.count ? `${bytesWords(u.bytes)} kept in ${u.count} ${u.count === 1 ? "copy" : "copies"}, for reading with no signal.` : "Nothing is saved here."; };
        del.addEventListener("click", async () => { del.disabled = true; const ok = await off.wipe(); said.textContent = ok ? "Deleted. Nothing is saved here." : "Could not delete it all. Try again."; if (ok) await count(); del.disabled = false; });
        box.append(row("Saved on this phone", said, del)); count();
      }
      box.append(links);
      const v = el("p", "hint", "Version: reading…"); box.append(v);
      caches?.keys?.().then((k) => { const b = k.find((x) => x.startsWith("harbor-")); v.textContent = `${info.you() ? `Signed in as ${info.you()}. ` : ""}Version ${b ? b.slice(7) : "not kept on this phone yet"}.`; }).catch(() => { v.textContent = ""; });
      if (info.id?.()) { // names can be changed; this can't. It is an address, not a key.
        const copy = el("button", "btn-ghost", "Copy"), id = el("span", "", info.id()); copy.type = "button";
        copy.addEventListener("click", () => { navigator.clipboard?.writeText(info.id()).then(() => { copy.textContent = "Copied"; buzz(8); }).catch(() => { copy.textContent = "Press and hold the ID"; }); });
        links.before(row("Your member ID", id, copy));
      }
      sheet.open("Settings", box);
    },
  };
}
