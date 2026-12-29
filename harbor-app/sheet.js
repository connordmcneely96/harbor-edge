// One bottom sheet for the whole app (runway 296): a native dialog, so Back, Escape and a tap outside all close it and
// the page behind can't be reached. Drag it down by its head to put it away; the Close button does the same.

import { rehome } from "./pwa.js";

/** Let go after this much of a pull, or a quick flick, and the sheet closes. */
export function closesOn(dy, ms, height) { return dy > Math.min(160, height * 0.3) || (dy > 24 && dy / Math.max(1, ms) > 0.6); }

export function createSheet(dialog) {
  const head = dialog.querySelector(".sheet-head"), title = dialog.querySelector(".sheet-title"), body = dialog.querySelector(".sheet-body");
  let start = null, onClose = null;
  const close = () => { if (dialog.open) dialog.close(); };
  dialog.querySelector(".sheet-close").addEventListener("click", close);
  dialog.addEventListener("close", () => { rehome(dialog); dialog.style.removeProperty("--pull"); const f = onClose; onClose = null; f?.(); });
  if (!("closedBy" in HTMLDialogElement.prototype)) dialog.addEventListener("click", (e) => { if (e.target === dialog && e.clientY < dialog.getBoundingClientRect().top) close(); });

  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || !e.isPrimary) return;
    start = { y: e.clientY, t: e.timeStamp }; head.setPointerCapture(e.pointerId); dialog.classList.add("pulled");
  });
  head.addEventListener("pointermove", (e) => { if (start) dialog.style.setProperty("--pull", `${Math.max(0, e.clientY - start.y)}px`); });
  const end = (e) => {
    if (!start) return;
    const s = start; start = null; dialog.classList.remove("pulled");
    if (e.type === "pointerup" && closesOn(e.clientY - s.y, e.timeStamp - s.t, dialog.offsetHeight)) close();
    else dialog.style.removeProperty("--pull");
  };
  head.addEventListener("pointerup", end); head.addEventListener("pointercancel", end);

  return {
    open(name, content, { closed = null, wide = false, fit = false } = {}) {
      title.textContent = name; body.replaceChildren(content); body.scrollTop = 0; onClose = closed;
      dialog.classList.toggle("tall", wide); dialog.classList.toggle("fit", fit);
      if (!dialog.open) dialog.showModal();
    },
    fill(content) { body.replaceChildren(content); },
    close,
    get isOpen() { return dialog.open; },
  };
}
