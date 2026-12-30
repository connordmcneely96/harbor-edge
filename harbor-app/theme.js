// Night, Day or the phone's own setting (runway 301). A classic script in <head>, so the page never flashes the wrong one.
// Rowboat's screens inside Harbor read the same choice from Rowboat's own key, so both change together.
(function () {
  var dark = matchMedia("(prefers-color-scheme: dark)");
  function paint(choice) {
    var day = choice === "light" || (choice === "system" && !dark.matches);
    document.documentElement.dataset.theme = day ? "day" : "night";
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = day ? "#f2f6f7" : "#08141d";
  }
  function read() { try { return localStorage.getItem("rowboat-theme") || "dark"; } catch (e) { return "dark"; } }
  window.HARBOR_THEME = { read: read, set: function (c) { try { localStorage.setItem("rowboat-theme", c); } catch (e) { /* storage off */ } paint(c); } };
  // Extra text size on top of the phone's own (308): "", "big" or "biggest".
  function size(v) { var h = document.documentElement; if (v === "big" || v === "biggest") h.dataset.text = v; else delete h.dataset.text; }
  function readSize() { try { return localStorage.getItem("harbor-text") || ""; } catch (e) { return ""; } }
  window.HARBOR_TEXT = { read: readSize, set: function (v) { try { localStorage.setItem("harbor-text", v); } catch (e) { /* storage off */ } size(v); } };
  size(readSize());
  paint(read());
  dark.addEventListener("change", function () { paint(read()); });
})();
