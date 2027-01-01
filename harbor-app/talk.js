// Hold to talk (runway 24): a microphone button for a text box. Hold to record and let go to stop; or tap to start and tap again.
// Slide away while holding to cancel. The recording goes to POST <api>/api/v1/talk and only words come back, into the box after
// what is already there. Nothing is sent from here: the person taps Send. The sound is kept nowhere, and the phone is asked for
// the microphone only at the first press, never when the app opens.

import { el } from "./progress.js";

export const MAX_SECONDS = 60;
export const MAX_BYTES = 2 * 1024 * 1024;
const HOLD_MS = 350, SLIDE_PX = 40;

/** One plain line for each way it can stop. */
export const SAYS = {
  none: "This phone can't record here. Type it.",
  refused: "The microphone is off for this app. Type it, or allow it in the phone's site settings.",
  nomic: "No microphone found. Type it.",
  offline: "No connection, and the recording was not kept. Type it, or try again.",
  signedOut: "Signed out. Sign in, then try again.",
  long: "That recording is too long. Keep it under a minute.",
  failed: "Could not turn that into words. Try again, or type it.",
  busy: "Voice is not answering right now. Type it, or try again in a minute.",
  silence: "Heard nothing. Hold the button and speak.",
  listening: "Listening… let go to stop, or slide away to cancel.",
  tapping: "Listening… tap again to stop.",
  cancel: "Let go to cancel.",
  working: "Writing it down…",
};

/** New words go after the ones already in the box; nothing typed is dropped. */
export function addWords(have, words) {
  const w = String(words ?? "").trim();
  if (!w) return have;
  if (!have.trim()) return have + w;
  return have + (/\s$/.test(have) ? "" : " ") + w;
}

/** Why getUserMedia failed, as one of our lines. */
export function whyNot(err) {
  const n = err?.name;
  return n === "NotAllowedError" || n === "SecurityError" ? SAYS.refused : n === "NotFoundError" || n === "OverconstrainedError" ? SAYS.nomic : SAYS.none;
}

/** Our line for a reply from the route: the route's own text when it has one. */
export function lineFor(status, body) {
  if (status === 401) return SAYS.signedOut;
  if (typeof body?.text === "string" && body.text) return body.text;
  return status === 413 ? SAYS.long : status >= 500 ? SAYS.failed : SAYS.busy;
}

const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
let active = null; // one recording at a time, across the whole app

/**
 * Make the button. `area` is the text box; `say(line)` shows a status line. Returns { button, cancel }.
 * `env` is for tests: { media, Recorder, fetch, now }.
 */
export function createTalk({ api, area, say, label = "", env = {} }) {
  const media = env.media ?? (() => navigator.mediaDevices?.getUserMedia?.({ audio: true }));
  const Recorder = env.Recorder ?? globalThis.MediaRecorder, doFetch = env.fetch ?? ((u, i) => fetch(u, i)), now = env.now ?? (() => Date.now());
  const button = el("button", label ? "chip talk" : "icon-btn talk"); button.type = "button";
  button.innerHTML = MIC + (label ? `<span>${label}</span>` : ""); button.setAttribute("aria-label", "Talk: hold to speak, or tap to start and tap to stop");
  let rec = null, stream = null, chunks = [], pressAt = 0, tapMode = false, stopOnUp = false, away = false, cancelled = false, timer = 0, busy = false, start = 0, down = false, turn = 0;

  const off = () => { clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); stream = null; rec = null; button.setAttribute("aria-pressed", "false"); button.classList.remove("rec", "away"); if (active === handle) active = null; };
  function finish(discard) {
    if (!rec) return;
    cancelled = discard; const r = rec;
    if (r.state !== "inactive") r.stop(); else { chunks = []; off(); }
  }
  async function begin() {
    if (busy || rec) return false;
    active?.cancel(); say("");
    const mine = ++turn; active = handle;
    if (!Recorder || !navigator.mediaDevices?.getUserMedia && !env.media) { say(SAYS.none); return false; }
    let got; try { got = await media(); } catch (e) { if (mine === turn) say(whyNot(e)); return false; }
    if (mine !== turn) { got?.getTracks().forEach((t) => t.stop()); return false; } // the screen closed while the phone was still asking: never listen behind it
    stream = got;
    if (!stream) { say(SAYS.none); return false; }
    chunks = []; cancelled = false; away = false;
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => Recorder.isTypeSupported?.(t));
    try { rec = type ? new Recorder(stream, { mimeType: type }) : new Recorder(stream); } catch { off(); say(SAYS.none); return false; }
    rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    rec.onstop = () => { const kind = rec?.mimeType || type || "audio/webm", parts = chunks; chunks = []; const drop = cancelled; off(); if (!drop) send(new Blob(parts, { type: kind })); else say(""); };
    rec.start(); start = now(); active = handle;
    button.setAttribute("aria-pressed", "true"); button.classList.add("rec");
    timer = setTimeout(() => finish(false), MAX_SECONDS * 1000);
    say(SAYS.listening);
    return true;
  }
  async function send(blob) {
    if (!blob.size) { say(SAYS.silence); return; }
    if (blob.size > MAX_BYTES) { say(SAYS.long); return; }
    const mine = turn; busy = true; button.disabled = true; say(SAYS.working);
    const r = await doFetch(`${api}/api/v1/talk`, { method: "POST", credentials: "include", headers: { "content-type": blob.type.split(";")[0] || "audio/webm" }, body: blob }).catch(() => null);
    const body = r ? await r.json().catch(() => null) : null;
    busy = false; button.disabled = false;
    if (mine !== turn) return; // another conversation is open now: these words are not for it
    if (!r) { say(SAYS.offline); return; }
    if (r.ok && body?.kind === "words" && typeof body.text === "string") {
      area.value = addWords(area.value, body.text); // after what is there; the person taps Send
      area.dispatchEvent(new Event("input", { bubbles: true })); say("");
      area.focus?.();
    } else say(r.ok && body?.kind === "silence" ? SAYS.silence : lineFor(r.status, body));
  }

  button.addEventListener("pointerdown", async (e) => {
    if (e.button > 0 || busy) return;
    e.preventDefault(); button.setPointerCapture?.(e.pointerId);
    pressAt = now(); down = true;
    if (rec) { stopOnUp = true; return; } // second tap of tap-to-talk
    stopOnUp = false; tapMode = false;
    const ok = await begin();
    if (!ok) down = false;
    else if (!down) { tapMode = true; say(SAYS.tapping); } // let go while the phone was still asking: it keeps listening until the next tap
  });
  button.addEventListener("pointermove", (e) => {
    if (!rec || stopOnUp || tapMode) return;
    const b = button.getBoundingClientRect();
    const out = e.clientX < b.left - SLIDE_PX || e.clientX > b.right + SLIDE_PX || e.clientY < b.top - SLIDE_PX || e.clientY > b.bottom + SLIDE_PX;
    if (out !== away) { away = out; button.classList.toggle("away", out); say(out ? SAYS.cancel : SAYS.listening); }
  });
  button.addEventListener("pointerup", () => {
    const was = down; down = false;
    if (!was) return;
    if (stopOnUp) { stopOnUp = false; finish(false); return; }
    if (!rec) return; // still asking for the microphone
    if (away) { finish(true); return; }
    if (now() - pressAt >= HOLD_MS) finish(false); // held, so letting go stops it
    else { tapMode = true; say(SAYS.tapping); } // tapped: keeps listening until the next tap
  });
  button.addEventListener("pointercancel", () => { down = false; stopOnUp = false; if (rec) finish(true); });
  button.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); if (rec) finish(false); else begin().then((ok) => ok && say(SAYS.tapping)); } });
  button.addEventListener("contextmenu", (e) => e.preventDefault());
  globalThis.document?.addEventListener?.("visibilitychange", () => { if (document.hidden && rec) { finish(true); } }); // the app went away: stop listening

  const handle = { button, cancel: () => { turn++; finish(true); if (active === handle) active = null; }, recording: () => !!rec };
  return handle;
}
