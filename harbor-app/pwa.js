// The installed app (runway 296 / 649N): updates, the install card, offline and small messages.

import { el } from "./progress.js";

const $ = (id) => document.getElementById(id);
const LATER = "harbor-install-later";

/** Short feedback under the finger, where the phone has it. */
export function buzz(ms = 10) { try { navigator.vibrate?.(ms); } catch { /* not allowed: fine */ } }

let toastTimer = 0, asking = false;
/** One small message above the tabs. With an action it stays until tapped; a passing message never covers it. */
export function toast(text, action) {
  const t = $("toast"); if (!t || (asking && !action)) return;
  // Inside an open sheet the rest of the page can't be tapped, so the message sits in the sheet.
  const home = document.querySelector("dialog[open]") ?? document.body;
  if (t.parentNode !== home) { hideToast(); home.append(t); }
  asking = !!action;
  clearTimeout(toastTimer);
  t.replaceChildren(el("span", "", text));
  if (action) {
    const b = el("button", "", action.label); b.type = "button";
    b.addEventListener("click", () => { asking = false; hideToast(); action.run(); });
    t.append(b);
  }
  if (t.showPopover) { if (!t.matches(":popover-open")) t.showPopover(); } else t.hidden = false;
  if (!action || action.for) toastTimer = setTimeout(() => { asking = false; hideToast(); }, action?.for ?? 4000);
}
/** The sheet is closing: carry a message that is still up back to the page. */
export function rehome(from) {
  const t = $("toast"); if (!t || t.parentNode !== from) return;
  const up = t.childElementCount && (asking || toastTimer) && t.matches(":popover-open");
  document.body.append(t); if (up) t.showPopover?.();
}
function hideToast() { const t = $("toast"); if (t.hidePopover) { if (t.matches(":popover-open")) t.hidePopover(); } else t.hidden = true; }

/** A new version may switch by itself only while nothing is under way: just opened, no sheet, nothing typed. */
export function mayReload({ sinceOpen, sheetOpen, typed, touched }) { return sinceOpen < 8000 && !sheetOpen && !typed && !touched; }

/** Put away: nobody is reading, so only unsaved work holds a new version back. */
export function mayReloadAway({ sheetOpen, typed }) { return !sheetOpen && !typed; }

export function startPwa({ version = "" } = {}) {
  const opened = Date.now();
  let touched = false;
  addEventListener("pointerdown", () => { touched = true; }, { once: true, passive: true });

  // A tapped alert opens its screen in the app that is already open.
  navigator.serviceWorker?.addEventListener("message", (e) => { if (/^#\/[\w#/?=&.%-]*$/.test(e.data?.go ?? "")) location.hash = e.data.go; });
  addEventListener("offline", () => toast("No connection. Showing the last numbers Harbor read."));
  addEventListener("online", () => toast("Back online."));

  if ("serviceWorker" in navigator) {
    let asked = false; // reload only for a switch this page asked for, never under someone's hands
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (asked) { asked = false; location.reload(); } });
    const typing = () => [...document.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=time]),textarea")].some((x) => x.value.trim());
    const switchTo = (worker) => { asked = true; worker.postMessage("switch"); };
    const offer = (worker) => {
      const go = () => switchTo(worker), typed = typing();
      if (mayReload({ sinceOpen: Date.now() - opened, sheetOpen: !!document.querySelector("dialog[open]"), typed, touched })) go();
      else toast("Harbor was updated.", { label: "Use the new one", run: go });
    };
    navigator.serviceWorker.register("/harbor/sw.js", { scope: "/harbor/", updateViaCache: "none" }).then((reg) => {
      if (reg.waiting && reg.active) offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => { if (w.state === "installed" && reg.active) offer(w); });
      });
      // A phone app is put away and picked up, not opened again: a new version that waits is taken while nobody is looking.
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) return void reg.update().catch(() => {});
        if (reg.waiting && reg.active && mayReloadAway({ sheetOpen: !!document.querySelector("dialog[open]"), typed: typing() })) switchTo(reg.waiting);
      });
    }).catch(() => { /* the app works without it */ });
  }

  // Install: Chrome hands over the prompt; the card shows it on our terms, once a month at most.
  const card = $("install"); let ask = null;
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); ask = e;
    let later = 0; try { later = Number(localStorage.getItem(LATER)) || 0; } catch { /* storage off */ }
    card.hidden = standalone || Date.now() - later < 30 * 86_400_000;
  });
  addEventListener("appinstalled", () => { card.hidden = true; toast("Harbor is on your home screen."); });
  $("install-yes")?.addEventListener("click", async () => { card.hidden = true; await ask?.prompt(); ask = null; });
  $("install-no")?.addEventListener("click", () => { card.hidden = true; try { localStorage.setItem(LATER, String(Date.now())); } catch { /* fine */ } });
}
