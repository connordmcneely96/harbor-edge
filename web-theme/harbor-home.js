// Harbor is home (Connor, 5 Nov). Any Rowboat page opened directly in the browser opens inside Harbor instead:
//   /                 → /harbor/                      (the Bridge)
//   /<org>/…          → /harbor/#/r/<org>/…           (the same Rowboat screen, inside Harbor's shell)
// Left alone: pages already inside Harbor's frame, Rowboat's sign-in callback, and "?classic" (which keeps plain
// Rowboat for this tab until it's closed). Runs before Rowboat loads.
(function () {
  try {
    if (window.top !== window) return; // inside Harbor's own frame: never redirect (no Harbor-in-Harbor)
    var path = location.pathname, search = location.search;
    if (/(^|[?&])classic\b/.test(search)) { try { sessionStorage.setItem('harbor-classic', '1'); } catch (e) {} return; }
    try { if (sessionStorage.getItem('harbor-classic') === '1') return; } catch (e) {}
    if (path.indexOf('/auth/') === 0 || path.indexOf('/harbor') === 0) return;
    if (path === '/' || path === '') { location.replace('/harbor/' + location.hash); return; }
    location.replace('/harbor/#/r' + path + search);
  } catch (e) { /* stay on Rowboat */ }
})();
