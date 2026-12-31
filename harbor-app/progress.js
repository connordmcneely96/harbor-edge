// Progress (runway 294 / 649L): bars for each project and area, and merges a week. The counts come from GET
// <org host>/api/v1/sprints/progress, which reads the plan and GitHub; nothing is estimated here.
// Colours carry no meaning alone: every bar has its numbers as text and as its accessible name.

import { renderBackupStatus } from "./backups.js";

export const PILES = [["done", "Done", "Merged and live, or a person saw it work"], ["built", "Built", "Merged, not live or not checked yet"], ["doing", "In progress", "Part built, building or in review"], ["left", "Left", "Nothing merged yet"]];

/** "24%": what is built or done, of everything planned. One decimal under 10%, so early progress still shows. */
export function percent(t) {
  if (!t?.total) return "0%";
  const n = (100 * (t.done + t.built)) / t.total;
  if (n > 0 && n < 0.1) return "<0.1%";
  return `${n > 0 && n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.floor(n)}%`;
}
/** "built, 21% in progress": work that is merged in part or under way shows in words too, not only as a colour in the bar. */
export function started(t) {
  const n = t?.total ? Math.floor((100 * t.doing) / t.total) : 0;
  return n > 0 ? `built, ${n}% in progress` : "built";
}
export const words = (t) => PILES.map(([k, name]) => `${t[k]} ${name.toLowerCase()}`).join(", ");

export function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; }

/** One bar, split into the four piles. An empty pile draws nothing. */
export function bar(t, name) {
  const b = el("div", "pbar"); b.setAttribute("role", "img"); b.setAttribute("aria-label", `${name}: ${words(t)}, of ${t.total}`);
  for (const [k] of PILES) if (t[k] > 0) { const s = el("i", `p-${k}`); s.style.flexGrow = String(t[k]); b.append(s); }
  return b;
}

/** "1 Dec" from "2026-12-01". */
export function weekName(start) {
  const d = new Date(`${start}T00:00:00Z`);
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;
}

/** Merged pull requests a week, as columns. Tap one to read it; the last is this week so far. */
export function weekChart(weeks) {
  const fig = el("figure", "weeks"), max = Math.max(1, ...weeks.map((w) => w.merged)), last = weeks.length - 1;
  const head = el("figcaption"), title = el("span", "", "Pull requests merged each week"), read = el("b"); read.setAttribute("role", "status");
  head.append(title, read);
  const plot = el("div", "weeks-plot"), axis = el("div", "weeks-axis");
  const pick = (i) => {
    read.textContent = `${weeks[i].merged} ${i === last ? "this week so far" : `in the week of ${weekName(weeks[i].start)}`}`;
    [...plot.children].forEach((c, j) => c.setAttribute("aria-pressed", String(i === j)));
  };
  weeks.forEach((w, i) => {
    const b = el("button", "week"); b.type = "button";
    b.setAttribute("aria-label", `${w.merged} merged, week of ${weekName(w.start)}`);
    const c = el("i"); c.style.height = `${(100 * w.merged) / max}%`; b.append(c);
    b.addEventListener("click", () => pick(i));
    plot.append(b);
  });
  axis.append(el("span", "", weekName(weeks[0].start)), el("span", "", "This week"));
  axis.setAttribute("aria-hidden", "true");
  fig.append(head, plot, axis); pick(last);
  return fig;
}

const share = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : "–");
const span = (h) => (h == null ? "–" : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`);
/** How good the work is (102), beside how much of it there is: four numbers for the last four weeks, each with the four before. */
/** Questions asked for each merged pull request (156). A word stays a word: "not on record" is never shown as 0. */
export function askRow(rate) {
  if (rate === undefined) return [];
  const v = typeof rate === "number" && Number.isFinite(rate) ? String(rate) : typeof rate === "string" && rate ? rate[0].toUpperCase() + rate.slice(1, 40) : "Could not read";
  return [["Questions to you per merge", v, ""]];
}
export function qualityRows(q, before, rate) {
  const was = (x) => (before?.settled ? `${x} before` : "");
  return [
    ["Used of what was finished", share(q.merged, q.settled), was(share(before?.merged, before?.settled))],
    ["Opened to merged, half within", span(q.hours), was(span(before?.hours))],
    ["Needed more than one try", q.tasks ? `${q.reworked} of ${q.tasks}` : "None on record", ""],
    ["Undone after the merge", String(q.undone), was(String(before?.undone ?? 0))],
    ...askRow(rate),
  ];
}
export function qualityList(q, before, rate) {
  const box = el("div", "quality"), dl = el("dl", "facts flat"); box.append(el("p", "quality-h", "How the work went, last four weeks"));
  for (const [k, v, w] of qualityRows(q, before, rate)) { const r = el("div"), dd = el("dd", "", v); if (w) dd.append(el("span", "quality-was", w)); r.append(el("dt", "", k), dd); dl.append(r); }
  box.append(dl); return box;
}

/** Cost per passed build (202), under the quality numbers. null = could not read; [] = none on record; an old answer has no field at all. */
export function costRows(costs) {
  if (costs === null) return [["Cost per passed build", "Could not read", ""]];
  if (!Array.isArray(costs)) return [];
  if (!costs.length) return [["Cost per passed build", "None on record", ""]];
  return costs.filter((c) => c && typeof c === "object").map((c) => {
    const n = Number.isFinite(c.passed) ? c.passed : 0;
    return [String(c.agent ?? "unknown").slice(0, 40), `${n} passed · ${String(c.text ?? "not on record")}`, ""];
  });
}
export function costList(costs) {
  const rows = costRows(costs); if (!rows.length) return null;
  const box = el("div", "quality"), dl = el("dl", "facts flat"); box.append(el("p", "quality-h", "Cost per build that passed"));
  for (const [k, v] of rows) { const r = el("div"); r.append(el("dt", "", k), el("dd", "", v)); dl.append(r); }
  box.append(dl); return box;
}

/** Backups (40), folded: when the last tested copy was made, and every run behind it. */
export function backupBox(list) {
  const box = el("details", "backups"), good = list.find((b) => b.status === "success"), body = el("div");
  box.append(el("summary", "", good ? `Last tested backup: ${new Date(good.timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : "No tested backup yet"), body);
  renderBackupStatus(body, { backups: list });
  return box;
}

/** A project's line: name, share built, bar, and the four numbers. */
export function projectRow(g, { numbers = true } = {}) {
  const box = el("div", "proj"), top = el("div", "proj-top");
  top.append(el("span", "proj-name", g.name), el("b", "proj-pct", percent(g)), el("span", "proj-of", started(g)));
  box.append(top, bar(g, g.name));
  if (numbers) {
    const l = el("ul", "piles");
    for (const [k, name] of PILES) { const li = el("li"); li.append(el("i", `key p-${k}`), el("b", "", g[k]), el("span", "", name)); l.append(li); }
    box.append(l);
  }
  return box;
}

export function freshness(p, now = Date.now()) {
  const m = Math.max(0, Math.round((now - Date.parse(p.at)) / 60000));
  const when = m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  return p.github === false ? `GitHub could not be read. Plan as of ${when}.` : `Read from GitHub ${when}`;
}

/** The Bridge's card (both MVPs and the weeks) and the Builds tab's one-line version. */
export function renderProgress(p, { card, line, stale = false }) {
  const mvps = (p?.groups ?? []).filter((g) => g.key === "harbor" || g.key === "nexus");
  if (card) {
    const kids = mvps.map((g) => projectRow(g));
    if (p?.weeks?.length) kids.push(weekChart(p.weeks));
    else if (p) kids.push(el("p", "hint", "Merges a week: unknown. GitHub could not be read."));
    if (p?.quality) kids.push(qualityList(p.quality, p.qualityBefore, p.asksPerMerge));
    try { const c = p && "costs" in p ? costList(p.costs) : null; if (c) kids.push(c); } catch { /* the cost lines never stop the card */ }
    if (p?.backups?.length) kids.push(backupBox(p.backups));
    kids.push(el("p", "fresh", p ? `${stale ? "Offline. " : ""}${freshness(p)}` : "Can't read the sprint list right now."));
    card.replaceChildren(...kids);
  }
  if (line) line.replaceChildren(...(mvps[0] ? [projectRow(mvps[0], { numbers: false })] : []));
}
