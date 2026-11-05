// Harbor: Night is the default look (634C). Runs before Rowboat's theme.js, so a person who has never picked a
// theme starts in Night; anyone who chose Light or System in Settings keeps their choice.
(function () {
  try {
    if (!localStorage.getItem('rowboat-theme')) localStorage.setItem('rowboat-theme', 'dark');
  } catch (e) { /* storage blocked: Rowboat falls back to the system setting */ }
})();
