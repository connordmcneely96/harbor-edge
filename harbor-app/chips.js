// Quick buttons above the message box (runway 33, part 1, #492).
// Pure code: no network, no model, no storage. Never sends by itself.

export const MAX_CHIPS = 4;
export const MIN_BUTTON_HEIGHT_PX = 44;

const FORBIDDEN_RE = /\b(?:approve|merge|deploy)\b/i;
const VALID_PLACES = new Set(["card", "build", "thread", "bridge"]);

// Every fact must be known and true. One nobody read is left out: a button that may not work is worse than none.
const CATALOG = [
  {
    id: "build-it",
    label: "Build it",
    text: "Build it.",
    places: ["card"],
    canShow: (facts) => facts.hasCard === true && facts.paused === false && facts.buildsAvailable === true,
  },
  {
    id: "revise",
    label: "Revise",
    text: "Revise this: ",
    places: ["card", "build"],
    canShow: (facts) => facts.hasCard === true || facts.hasBuild === true,
  },
  {
    // Fills "Send back: " only. The person's own words follow; nothing is sent. Shown only when that build waits for a person.
    id: "send-back",
    label: "Send back",
    text: "Send back: ",
    places: ["build", "thread"],
    canShow: (facts) => facts.hasBuild === true && facts.buildWaiting === true,
  },
  {
    id: "ask-claude",
    label: "Ask Claude",
    text: "@Claude ",
    places: ["card", "build", "thread", "bridge"],
    canShow: (facts) => facts.claudeAvailable === true,
  },
  {
    id: "who-has-this",
    label: "Who has this",
    text: "Who has this?",
    places: ["card", "build", "thread", "bridge"],
    canShow: (facts) => facts.ownerLookupAvailable === true,
  },
  {
    id: "make-audio",
    label: "Make audio",
    text: "Make audio for this.",
    places: ["card", "thread", "bridge"],
    canShow: (facts) => facts.hasNotebook === true,
  },
  {
    id: "check-status",
    label: "Check status",
    text: "What is the current status?",
    places: ["build", "bridge"],
    canShow: (facts) => facts.statusAvailable === true,
  },
];

function wordCount(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function cleanLabel(v) {
  return String(v ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isSafeChip(chip) {
  if (!chip || typeof chip !== "object") return false;
  const label = cleanLabel(chip.label);
  if (!label || wordCount(label) > 3) return false;
  if (FORBIDDEN_RE.test(label) || FORBIDDEN_RE.test(String(chip.id || ""))) return false;
  if (typeof chip.text !== "string" || !chip.text.trim()) return false;
  return true;
}

function usageCount(history, id) {
  if (!history || typeof history !== "object" || Array.isArray(history)) return 0;
  if (!Object.prototype.hasOwnProperty.call(history, id)) return 0;
  const n = history[id];
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Status-preserving variant distinguishing "could not read", "not on record", and "nothing found". */
export function chipsWithStatus(place, facts, history = {}) {
  if (typeof place !== "string" || !VALID_PLACES.has(place)) {
    return { status: "not on record", chips: [] };
  }
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) {
    return { status: "could not read", chips: [] };
  }
  const eligible = CATALOG
    .filter((entry) => entry.places.includes(place) && entry.canShow(facts))
    .map((entry, idx) => ({
      id: entry.id,
      label: cleanLabel(entry.label),
      text: entry.text,
      _order: idx,
      _uses: usageCount(history, entry.id),
    }))
    .filter(isSafeChip);
  eligible.sort((a, b) => b._uses - a._uses || a._order - b._order);
  // Freeze each chip and the returned list so order never shifts while a thread is open.
  const chips = Object.freeze(
    eligible.slice(0, MAX_CHIPS).map((c) => Object.freeze({ id: c.id, label: c.label, text: c.text })),
  );
  return { status: chips.length === 0 ? "nothing found" : "ok", chips };
}

/** Return at most four safe, working chips for `place` given `facts` and optional usage `history`. */
export function chipsFor(place, facts, history = {}) {
  return chipsWithStatus(place, facts, history).chips;
}

/** Record one chip tap in a new history object without mutating the old one. */
export function used(history, chip) {
  const next = {};
  if (history && typeof history === "object" && !Array.isArray(history)) {
    for (const [k, v] of Object.entries(history)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) next[k] = v;
    }
  }
  const id = typeof chip === "string" ? chip : chip && typeof chip === "object" ? chip.id : "";
  if (typeof id === "string" && id.trim()) {
    next[id] = (next[id] ?? 0) + 1;
  }
  return next;
}

/**
 * Render chips as real keyboard-reachable buttons >= 44px high using textContent only.
 * Draws nothing (returns null) when there are no chips.
 * Clicking only calls `fill(chip.text)`.
 */
export function render(chips, fill, doc = globalThis.document) {
  if (!Array.isArray(chips) || chips.length === 0) return null;
  if (!doc || typeof doc.createElement !== "function") return null;
  const safe = chips.filter(isSafeChip).slice(0, MAX_CHIPS);
  if (safe.length === 0) return null;
  const bar = doc.createElement("div");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Quick actions");
  for (const chip of safe) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = cleanLabel(chip.label);
    if (btn.style) {
      btn.style.minHeight = `${MIN_BUTTON_HEIGHT_PX}px`;
    }
    btn.addEventListener("click", () => {
      if (typeof fill === "function") fill(chip.text);
    });
    bar.appendChild(btn);
  }
  return bar;
}

function sameThread(link, thread) {
  const m = /^\/[^/?#]+\/s\/([^/?#]+)\/t\/([^/?#]+)/.exec(typeof link === "string" ? link : "");
  return !!m && m[1] === thread.space && m[2] === thread.root;
}

/**
 * Work out the place and the facts for one open thread from the last Bridge answer the app already loaded.
 * Returns null when there is no answer (could not read: no buttons). A fact the Bridge did not carry is left out (undefined),
 * so its button is left out. Never turns a missing list into "no card" or "no build".
 */
export function threadFacts(bridge, thread) {
  if (!bridge || typeof bridge !== "object" || !thread || typeof thread.space !== "string" || typeof thread.root !== "string") return null;
  const facts = {};
  if (typeof bridge.paused === "boolean") facts.paused = bridge.paused;
  let place = "thread";
  if (Array.isArray(bridge.decide)) {
    facts.hasCard = bridge.decide.some((x) => x && sameThread(x.link, thread));
    if (facts.hasCard) place = "card";
  }
  if (Array.isArray(bridge.building)) {
    const hit = bridge.building.find((x) => x && sameThread(x.link, thread));
    facts.hasBuild = !!hit;
    if (hit) {
      facts.buildWaiting = !!hit.blocked && !hit.failed;
      if (place === "thread") place = "build";
    }
  }
  return { place, facts };
}
