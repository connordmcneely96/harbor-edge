// Backup and restore status (H-8HCSQF): one row per BackupDrill, with search and a success/failure filter.
// Drill text is data: everything goes in through textContent, never as HTML.
//
//   interface BackupDrill { backupId: string; timestamp: number; status: "success" | "failure"; details: string }
//   interface BackupStatusProps { backups: BackupDrill[]; onFilter: (filter: string) => void }

/** Drills matching a filter, newest first. The filter is "success", "failure" or words matched against id, status and details. */
export function filterBackups(backups, filter) {
  const q = String(filter ?? "").trim().toLowerCase();
  const list = (Array.isArray(backups) ? backups : []).filter((b) => b && typeof b.backupId === "string");
  const hit = (b) => !q || b.status === q || [b.backupId, b.status, b.details].some((v) => String(v ?? "").toLowerCase().includes(q));
  return list.filter(hit).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

/** One line of words for the whole list, so a screen reader hears the result of a filter. */
export function summary(backups, shown) {
  const all = Array.isArray(backups) ? backups : [], bad = all.filter((b) => b.status === "failure").length;
  if (!all.length) return "No backup drills recorded yet.";
  return `${shown.length} of ${all.length} drills shown. ${bad ? `${bad} failed.` : "None failed."}`;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

/** Draws the status into `root` and returns { update(backups) }. `onFilter` hears every change of the filter. */
export function renderBackupStatus(root, { backups, onFilter }) {
  let data = backups, filter = "";
  const label = el("label", "sr", "Search backup logs"); label.htmlFor = "backups-search";
  const input = el("input", "catalog-search"); input.id = "backups-search"; input.type = "search"; input.placeholder = "Search by id or details"; input.autocomplete = "off";
  const chips = el("div", "chips"); chips.setAttribute("role", "group"); chips.setAttribute("aria-label", "Filter by result");
  const status = el("p", "hint"); status.setAttribute("role", "status");
  const list = el("ul", "rows");
  const set = (f) => { filter = f; input.value = f === "success" || f === "failure" ? "" : f; draw(); if (typeof onFilter === "function") onFilter(f); };
  for (const [f, name] of [["", "All"], ["success", "Succeeded"], ["failure", "Failed"]]) {
    const b = el("button", "chip", name); b.type = "button"; b.dataset.filter = f;
    b.addEventListener("click", () => set(f)); chips.append(b);
  }
  input.addEventListener("input", () => set(input.value));
  function draw() {
    for (const b of chips.children) b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
    const shown = filterBackups(data, filter);
    status.textContent = summary(data, shown);
    list.replaceChildren(...shown.map((b) => {
      const li = el("li"), row = el("div", `row ${b.status === "failure" ? "fail" : "merged"}`), meta = el("span", "meta");
      meta.append(el("span", "", Number.isFinite(b.timestamp) ? new Date(b.timestamp).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "no time"));
      row.append(el("span", `tag ${b.status === "failure" ? "fail" : "merged"}`, b.status === "failure" ? "Failed" : "Succeeded"), el("span", "title", b.backupId), meta, el("span", "meta", b.details ?? ""));
      li.append(row); return li;
    }));
  }
  root.replaceChildren(label, input, chips, status, list); draw();
  return { update(next) { data = next; draw(); } };
}
