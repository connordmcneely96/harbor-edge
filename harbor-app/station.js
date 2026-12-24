// Station-lite map (T14, runway 34): a compact Harbor-shaped map of lanes, stages and crew from the Bridge payload only.
// No extra requests, no outside art, nothing invented: empty lanes stay empty and unknown values show "—".
// Text goes in through textContent only (CSP-safe). Respects prefers-reduced-motion via CSS.

export const STATION_STAGES = [
  { key: "onDeck", label: "ON DECK", name: "On deck" },
  { key: "building", label: "BUILDING", name: "Building" },
  { key: "review", label: "REVIEW", name: "Review" },
  { key: "shipped", label: "SHIPPED", name: "Shipped" },
];

const KNOWN_LANES = [
  { key: "engine", label: "ENGINE" },
  { key: "ui", label: "UI" },
];
const NS = "http://www.w3.org/2000/svg";
const COL_X = [104, 192, 280, 368];
const COL_W = 78;
const MAX_PIPS = 6;

const safeHttps = (u) => (typeof u === "string" && /^https:\/\/[^\s<>"']+$/.test(u) ? u : null);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const laneOf = (x) => (x?.lane === "engine" || x?.lane === "ui" ? x.lane : "other");

function crewFromEngine(entry) {
  const text = String(entry?.text || "").trim();
  const lead = (text.match(/^([A-Za-z][A-Za-z0-9_-]*)\b/) || [])[1] || "Engine";
  const id = lead.toLowerCase();
  const glyph = String(entry?.glyph || "");
  const state = glyph === "⚠" || /\bstopped\b/i.test(text)
    ? "failed"
    : glyph === "⏸" || /\bwaits? for you\b/i.test(text)
      ? "waiting"
      : glyph === "✅" || /\bopened a pull request\b/i.test(text)
        ? "done"
        : "working";
  return { id, name: cap(lead), state, text, link: safeHttps(entry?.link) };
}

function seatState(seat) {
  if (!seat.ok) return { state: "quiet", status: "QUIET" };
  const line = String(seat.line || "");
  if (/waiting for an answer/i.test(line)) return { state: "waiting", status: "WAITING" };
  if (/last post/i.test(line)) return { state: "online", status: "ONLINE" };
  return { state: "idle", status: "IDLE" };
}

/** Pure model of lanes, stages and crew built strictly from GET /api/v1/bridge. */
export function stationModel(d) {
  const builds = d?.builds && typeof d.builds === "object" ? d.builds : null;
  const stageItems = Object.fromEntries(
    STATION_STAGES.map(({ key }) => [key, builds ? (Array.isArray(builds[key]) ? builds[key] : []) : null]),
  );

  const stages = STATION_STAGES.map(({ key, label, name }) => {
    const items = stageItems[key];
    const failed = key === "building" && items ? items.filter((x) => x?.failed).length : 0;
    const blocked = key === "building" && items ? items.filter((x) => !x?.failed && x?.blocked).length : 0;
    const blind = key === "review" && !!d?.review && d.review.open == null && (!items || items.length === 0);
    return { key, label, name, count: items ? items.length : null, failed, blocked, blind };
  });

  const total = builds ? stages.reduce((sum, s) => sum + (s.count || 0), 0) : null;
  const hasOther = builds
    ? STATION_STAGES.some(({ key }) => stageItems[key].some((x) => laneOf(x) === "other"))
    : false;
  const laneDefs = hasOther ? [...KNOWN_LANES, { key: "other", label: "NO LANE" }] : KNOWN_LANES;
  const limit = typeof d?.lanes?.limit === "number" ? d.lanes.limit : null;

  const lanes = laneDefs.map(({ key, label }) => {
    const open = key !== "other" && typeof d?.lanes?.[key] === "number" ? d.lanes[key] : null;
    const cells = STATION_STAGES.map(({ key: stage }) => {
      const items = stageItems[stage];
      if (!items) return { stage, count: null, pips: [] };
      const mine = items.filter((x) => laneOf(x) === key);
      // Priority order for pips matches the Builds board: failed, then blocked, then active.
      const pips = [...mine]
        .sort((a, b) => (b?.failed ? 2 : b?.blocked ? 1 : 0) - (a?.failed ? 2 : a?.blocked ? 1 : 0))
        .slice(0, MAX_PIPS)
        .map((x) => (stage === "building" && x?.failed ? "fail" : stage === "building" && x?.blocked ? "blocked" : "normal"));
      return { stage, count: mine.length, pips };
    });
    const laneTotal = builds ? cells.reduce((sum, c) => sum + (c.count || 0), 0) : null;
    const empty = builds ? laneTotal === 0 && (open === null || open === 0) : open === 0;
    const slotText = key === "other"
      ? `${laneTotal ?? 0} card${laneTotal === 1 ? "" : "s"}`
      : open != null && limit != null
        ? `${open}/${limit}${empty ? " · empty" : ""}`
        : empty
          ? "empty"
          : "—";
    return { key, label, open, limit: key === "other" ? null : limit, total: laneTotal, empty, slotText, cells };
  });

  const crew = [];
  const rawSeats = Array.isArray(d?.seats?.seats) ? d.seats.seats : [];
  for (const s of rawSeats) {
    if (!s || !s.id) continue;
    const { state, status } = seatState(s);
    crew.push({
      id: String(s.id),
      name: cap(String(s.id)),
      state,
      status,
      detail: String(s.line || ""),
      link: null,
      count: 0,
    });
  }

  const grouped = new Map();
  const rawEngines = Array.isArray(d?.engines) ? d.engines : [];
  for (const e of rawEngines) {
    if (!e) continue;
    const parsed = crewFromEngine(e);
    let g = grouped.get(parsed.id);
    if (!g) {
      g = { id: parsed.id, name: parsed.name, items: [], failed: 0, waiting: 0, working: 0, done: 0 };
      grouped.set(parsed.id, g);
    }
    g.items.push(parsed);
    g[parsed.state]++;
  }
  for (const g of grouped.values()) {
    const state = g.failed ? "failed" : g.waiting ? "waiting" : g.working ? "working" : "done";
    const status = g.failed
      ? `${g.failed} STOPPED`
      : g.waiting
        ? `${g.waiting} WAITING`
        : g.working
          ? `${g.working} BUILDING`
          : `${g.done} PR OPEN`;
    const detail = g.items.map((x) => x.text).filter(Boolean).join(" · ");
    const link = g.items.find((x) => x.link)?.link || null;
    crew.push({ id: g.id, name: g.name, state, status, detail, link, count: g.items.length, items: g.items });
  }

  const seatLine = d?.seats?.line ? String(d.seats.line) : "";
  const notes = [];
  if (!builds) notes.push("Update Harbor to see build stages.");
  if (seatLine) notes.push(seatLine);
  else if (stages.some((s) => s.blind)) notes.push("Open PRs can't be read right now (GitHub token needs Pull requests: Read).");

  return {
    hasBuilds: !!builds,
    paused: !!d?.paused,
    total,
    stages,
    lanes,
    crew,
    links: crew.flatMap((c) => {
      if (c.items?.length) return c.items.filter((x) => x.text || x.link);
      if (c.state === "waiting" || (c.state === "quiet" && c.detail && !seatLine.includes(c.detail))) {
        return [{ name: c.name, state: c.state, text: c.detail, link: c.link }];
      }
      return [];
    }),
    note: notes.join(" "),
  };
}

/** Accessible plain-text summary matching the exact stage, lane and crew data shown on the map. */
export function stationLabel(model) {
  const stagePart = model.stages.map((s) => `${s.name} ${s.count ?? "unknown"}${s.blind ? " (PR access off)" : ""}`).join(", ");
  const lanePart = model.lanes.map((l) => `${l.label.toLowerCase()} ${l.empty ? "empty" : l.slotText}`).join(", ");
  const crewPart = model.crew.length
    ? model.crew.map((c) => `${c.name} ${c.status.toLowerCase()}`).join(", ")
    : "no crew reported";
  return `Station map: ${stagePart}. Lanes: ${lanePart}. Crew: ${crewPart}.`;
}

function svgEl(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null && v !== false) e.setAttribute(k, String(v));
  }
  if (text != null) e.textContent = text;
  return e;
}

/** Two or three crew cards a row: four would cut the names on a phone. */
const crewCols = (model) => Math.max(2, Math.min(model.crew.length, 3));

function buildSvg(model) {
  const crewRows = model.crew.length ? Math.ceil(model.crew.length / crewCols(model)) : 0;
  const crewTop = 86 + model.lanes.length * 50 + 8;
  const height = model.crew.length ? crewTop + 14 + crewRows * 44 + 4 : crewTop + 58;
  const svg = svgEl("svg", {
    class: "station-svg",
    viewBox: `0 0 460 ${height}`,
    role: "img",
    "aria-label": stationLabel(model),
  });

  // Channel connectors between stage piers.
  for (let i = 0; i < COL_X.length - 1; i++) {
    const x1 = COL_X[i] + COL_W;
    const x2 = COL_X[i + 1];
    svg.append(svgEl("line", { class: "st-link", x1, y1: 38, x2: x2 - 2, y2: 38 }));
    svg.append(svgEl("polygon", { class: "st-arrow", points: `${x2 - 4},35 ${x2},38 ${x2 - 4},41` }));
  }

  // Stage piers.
  model.stages.forEach((s, i) => {
    const x = COL_X[i];
    const cx = x + COL_W / 2;
    const g = svgEl("g", { class: `st-col st-${s.key}` });
    g.append(svgEl("rect", { class: "st-pier", x, y: 12, width: COL_W, height: 52, rx: 10 }));
    g.append(svgEl("rect", { class: "st-pier-bar", x: x + 8, y: 16, width: COL_W - 16, height: 3, rx: 1.5 }));
    g.append(svgEl("text", { class: "st-lbl", x: cx, y: 33, "text-anchor": "middle" }, s.label));
    g.append(svgEl("text", { class: "st-num", x: cx, y: 56, "text-anchor": "middle" }, s.count == null ? "—" : String(s.count)));
    if (s.failed > 0) {
      g.append(svgEl("circle", { class: "st-dot fail", cx: x + COL_W - 12, cy: 48, r: 3.5 }));
    } else if (s.blocked > 0) {
      g.append(svgEl("circle", { class: "st-dot blocked", cx: x + COL_W - 12, cy: 48, r: 3.5 }));
    } else if (s.blind) {
      g.append(svgEl("circle", { class: "st-dot blind", cx: x + COL_W - 12, cy: 48, r: 3.5 }));
    } else if (s.key === "building" && s.count > 0) {
      g.append(svgEl("circle", { class: "st-dot active station-live", cx: x + COL_W - 12, cy: 48, r: 3.5 }));
    }
    svg.append(g);
  });

  // Lanes divider and rows.
  svg.append(svgEl("text", { class: "st-lbl", x: 12, y: 78 }, "LANES"));
  svg.append(svgEl("line", { class: "st-rule", x1: 62, y1: 75, x2: 448, y2: 75 }));

  model.lanes.forEach((lane, r) => {
    const ry = 86 + r * 50;
    const midY = ry + 22;
    svg.append(svgEl("line", { class: "st-channel", x1: COL_X[0], y1: midY, x2: COL_X[3] + COL_W, y2: midY }));
    svg.append(svgEl("text", { class: "st-lane-name", x: 12, y: ry + 18 }, lane.label));
    svg.append(svgEl("text", { class: `st-sub${lane.empty ? " st-empty-txt" : ""}`, x: 12, y: ry + 34 }, lane.slotText));

    lane.cells.forEach((cell, c) => {
      const x = COL_X[c];
      const g = svgEl("g", { class: `st-col st-${cell.stage}` });
      if (cell.count == null || cell.count === 0) {
        g.append(svgEl("rect", { class: "st-berth-empty", x, y: ry + 2, width: COL_W, height: 40, rx: 8 }));
        g.append(svgEl("text", { class: "st-zero", x: x + COL_W / 2, y: ry + 26, "text-anchor": "middle" }, cell.count == null ? "—" : "0"));
      } else {
        g.append(svgEl("rect", { class: "st-berth", x, y: ry + 2, width: COL_W, height: 40, rx: 8 }));
        cell.pips.forEach((kind, p) => {
          const px = x + 7 + (p % 3) * 11;
          const py = ry + (cell.pips.length > 3 ? 10 : 17) + Math.floor(p / 3) * 13;
          const cls = `st-pip${kind === "fail" ? " fail" : kind === "blocked" ? " blocked" : cell.stage === "building" && p === 0 ? " station-live" : ""}`;
          g.append(svgEl("rect", { class: cls, x: px, y: py, width: 8, height: 10, rx: 2 }));
        });
        g.append(svgEl("text", { class: "st-cell-num", x: x + COL_W - 8, y: ry + 27, "text-anchor": "end" }, String(cell.count)));
      }
      svg.append(g);
    });
  });

  // Crew dock.
  svg.append(svgEl("text", { class: "st-lbl", x: 12, y: crewTop + 4 }, "CREW"));
  svg.append(svgEl("line", { class: "st-rule", x1: 54, y1: crewTop + 1, x2: 448, y2: crewTop + 1 }));

  if (!model.crew.length) {
    svg.append(svgEl("rect", { class: "st-berth-empty", x: 12, y: crewTop + 14, width: 436, height: 34, rx: 9 }));
    svg.append(svgEl("text", { class: "st-zero", x: 230, y: crewTop + 35, "text-anchor": "middle" }, "No crew reported by Bridge."));
    return svg;
  }

  const cols = crewCols(model);
  const bw = Math.floor((436 - (cols - 1) * 8) / cols);
  model.crew.forEach((member, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const bx = 12 + col * (bw + 8);
    const by = crewTop + 14 + row * 44;
    const g = svgEl("g", { class: `st-crew st-crew-${member.state}` });
    g.append(svgEl("rect", { class: "st-crew-card", x: bx, y: by, width: bw, height: 36, rx: 9 }));
    const cx = bx + 16;
    const cy = by + 18;
    if (member.state === "working" || member.state === "online") {
      g.append(svgEl("circle", { class: `st-beacon-ring${member.state === "working" ? " station-live" : ""}`, cx, cy, r: 7 }));
      g.append(svgEl("circle", { class: "st-beacon-fill", cx, cy, r: 3.5 }));
    } else if (member.state === "waiting") {
      g.append(svgEl("polygon", { class: "st-beacon-ring", points: `${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}` }));
      g.append(svgEl("circle", { class: "st-beacon-fill", cx, cy, r: 2 }));
    } else if (member.state === "quiet" || member.state === "failed") {
      g.append(svgEl("circle", { class: "st-beacon-ring", cx, cy, r: 6.5 }));
      g.append(svgEl("line", { class: "st-beacon-slash", x1: cx - 4, y1: cy + 4, x2: cx + 4, y2: cy - 4 }));
    } else if (member.state === "done") {
      g.append(svgEl("circle", { class: "st-beacon-fill", cx, cy, r: 4.5 }));
    } else {
      g.append(svgEl("circle", { class: "st-beacon-idle", cx, cy, r: 5 }));
    }
    const maxChars = Math.max(8, Math.floor((bw - 38) / 8));
    const name = member.name.length > maxChars ? `${member.name.slice(0, maxChars - 1)}…` : member.name;
    g.append(svgEl("text", { class: "st-crew-name", x: bx + 30, y: by + 16 }, name));
    g.append(svgEl("text", { class: "st-crew-state", x: bx + 30, y: by + 30 }, member.status));
    svg.append(g);
  });

  return svg;
}

/** Updates the Station-lite map section on the Builds screen in lockstep with renderBuilds(). */
export function renderStation(d, { stale = false } = {}) {
  if (typeof document === "undefined") return null;
  const host = document.getElementById("station-map");
  if (!host) return null;
  const model = stationModel(d);
  host.replaceChildren(buildSvg(model));

  const state = document.getElementById("station-state");
  if (state) {
    state.textContent = stale ? "OFFLINE" : model.paused ? "PAUSED" : model.hasBuilds ? `${model.total} ON BOARD` : "NO DATA";
    state.className = `station-pill${stale ? " off" : model.paused ? " warn" : ""}`;
  }

  const list = document.getElementById("station-crew");
  if (list) {
    list.replaceChildren();
    for (const item of model.links) {
      const li = document.createElement("li");
      const href = safeHttps(item.link);
      const el = document.createElement(href ? "a" : "span");
      el.className = `station-detail st-crew-${item.state}`;
      if (href) { el.href = href; el.target = "_blank"; el.rel = "noopener"; }
      el.textContent = item.text || item.name;
      li.append(el);
      list.append(li);
    }
    list.hidden = !list.children.length;
  }

  const note = document.getElementById("station-note");
  if (note) {
    note.textContent = model.note;
    note.hidden = !model.note;
  }
  return model;
}
