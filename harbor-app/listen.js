// Read it to me (runway 172, part 2): a long answer, spoken by the phone's own voice (speechSynthesis): free, and no text leaves
// the phone. Every word goes through forSpeech first; a piece leftOver still finds something in is left out, never spoken.
// The rules are not written here: speech-rules.js is made from src/speech-text.ts when the app is installed (web-theme/apply.mjs).
// It never starts by itself, one at a time, and leaving the screen stops it.

const MAX_PIECE = 200;

/** The rules, or null when the file isn't there (then there is no button: nothing is spoken on a guess). */
export async function loadRules() {
  try {
    const r = await import("./speech-rules.js");
    return typeof r.forSpeech === "function" && typeof r.leftOver === "function" && typeof r.chunks === "function" ? r : null;
  } catch { return null; }
}

/** The pieces to hand to the voice. Empty when there is nothing to say. */
export function pieces(text, rules) {
  if (!rules || typeof text !== "string") return [];
  return rules.chunks(rules.forSpeech(text), MAX_PIECE).filter((p) => p.trim() && rules.leftOver(p).length === 0);
}

/**
 * One listener for the whole app. `synth` and `Utterance` are the phone's; tests hand in made-up ones.
 * State: "idle" | "playing" | "paused". `onChange(state, id)` tells the screen.
 */
export function createListener({ synth, Utterance, rules, onChange = () => {} }) {
  let state = "idle", id = null, list = [], at = 0, token = 0;
  const set = (s, who) => { state = s; id = s === "idle" ? null : who; try { onChange(state, id); } catch { /* a screen that errs does not stop the voice */ } };
  const voices = () => { try { return synth?.getVoices?.() ?? []; } catch { return []; } };
  const next = (mine) => {
    if (mine !== token) return; // a piece from something stopped or replaced: ignored
    if (at >= list.length) { set("idle"); return; }
    const u = new Utterance(list[at++]);
    u.onend = () => next(mine);
    u.onerror = () => { if (mine === token) { token++; set("idle"); } }; // "canceled" from our own stop arrives with an old token
    try { synth.speak(u); } catch { token++; set("idle"); }
  };
  const self = {
    get state() { return state; },
    get id() { return id; },
    /** A phone with no voice has no button. */
    available() { return !!(rules && synth && typeof Utterance === "function" && voices().length); },
    /** Voices load late on some phones: wait a moment for them, then say yes or no. */
    whenVoices(ms = 1500) {
      if (self.available()) return Promise.resolve(true);
      if (!rules || !synth || typeof Utterance !== "function" || typeof synth.addEventListener !== "function") return Promise.resolve(false);
      return new Promise((res) => {
        let t = null;
        const done = () => { clearTimeout(t); try { synth.removeEventListener("voiceschanged", done); } catch { /* fine */ } res(self.available()); };
        t = setTimeout(done, ms); synth.addEventListener("voiceschanged", done);
      });
    },
    /** What would be spoken: no button for a message that has nothing to say. */
    canSay(text) { return self.available() && pieces(text, rules).length > 0; },
    play(who, text) {
      if (!self.available()) return false;
      const p = pieces(text, rules);
      if (!p.length) return false;
      self.stop(); // another Listen stops the first
      list = p; at = 0; const mine = ++token; set("playing", who); next(mine);
      return true;
    },
    // Not synth.pause(): on Android it ends the voice and resume() stays silent. So the piece is dropped and said again from its start.
    pause() { if (state !== "playing") return; token++; at = Math.max(0, at - 1); try { synth.cancel(); } catch { /* nothing to cancel */ } set("paused", id); },
    resume() { if (state !== "paused") return; const mine = ++token; set("playing", id); next(mine); },
    stop() {
      token++; list = []; at = 0;
      try { synth?.cancel?.(); } catch { /* nothing to cancel */ }
      if (state !== "idle") set("idle");
    },
  };
  return self;
}

/**
 * The player: a sheet with Pause / Resume and Stop. Opening it starts the voice; closing it (or leaving the screen) stops it.
 * The listener is made once, when the rules have loaded. `synth` and `Utterance` default to the phone's own.
 */
export function createPlayer({ sheet, el, synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null, Utterance = typeof SpeechSynthesisUtterance !== "undefined" ? SpeechSynthesisUtterance : null, load = loadRules }) {
  let ls = null, rulesP = null, open = false, paint = () => {};
  const get = () => (rulesP ??= load().then((rules) => (ls = createListener({ synth, Utterance, rules, onChange: (s, id) => paint(s, id) }))));
  return {
    /** The listener, or null when this phone has no voice (the caller then shows no button). */
    async ready() { const l = await get(); return (await l.whenVoices()) ? l : null; },
    /** Would this text be spoken? Only after ready() said yes. */
    ok(text) { return !!ls && ls.canSay(text); },
    async open(who, title, text) {
      const l = await get();
      if (!l.canSay(text)) return false;
      const box = el("div", "listen-box"), status = el("p", "hint", "Reading it to you."), pause = el("button", "btn-ghost", "Pause"), stop = el("button", "btn-ghost", "Stop"), row = el("div", "listen-row");
      pause.type = "button"; stop.type = "button"; row.append(pause, stop); box.append(status, row);
      status.setAttribute("aria-live", "polite");
      paint = (s) => { pause.textContent = s === "paused" ? "Resume" : "Pause"; status.textContent = s === "paused" ? "Paused." : s === "idle" ? "Done." : "Reading it to you."; pause.disabled = s === "idle"; };
      pause.addEventListener("click", () => (l.state === "paused" ? l.resume() : l.pause()));
      stop.addEventListener("click", () => { l.stop(); sheet.close(); });
      sheet.open(title, box, { fit: true, closed: () => { open = false; l.stop(); } }); open = true; // before play: a sheet that was already open is replaced, not closed
      return l.play(who, text);
    },
    /** Leaving the screen. */
    stop() { ls?.stop(); if (open && sheet.isOpen) sheet.close(); }, // only its own sheet: another one may be open for another reason
  };
}
