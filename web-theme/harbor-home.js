// Harbor is the home page (Connor, 5 Nov): the bare address opens the Harbor app. Rowboat's own screens keep
// working at /<org>/…, and "/?classic" still opens Rowboat's start page. Runs before Rowboat loads.
(function () {
  try {
    if (location.pathname === '/' && !/(^|[?&])classic\b/.test(location.search)) location.replace('/harbor/' + location.hash);
  } catch (e) { /* stay on Rowboat */ }
})();
