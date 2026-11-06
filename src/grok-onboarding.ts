/**
 * Grok Bot Class onboarding page (GOAL #85, H-6VBZAJ; S8, lane ui).
 *
 * GET https://<APEX_DOMAIN>/onboarding/grok renders a static, phone-first HTML page: lesson links to
 * Grok Bot Class (an independent site, not affiliated with xAI), a Progress Tracker with a checkbox per
 * lesson, and a Get Started button to the site. Answered by the Worker (never wakes the container),
 * no outbound calls, no secrets. Checkbox state lives in the browser only (localStorage); progress is not
 * tracked across devices or sessions on our side, and no lesson content is copied or fetched.
 */

export const GROK_CLASS_URL = "https://grokbotclass.com/en";

export interface GrokLesson {
  id: string;
  title: string;
  /** Link to the lesson on Grok Bot Class. First slice: the site's lesson index. */
  url: string;
}

export const GROK_ONBOARDING_VERSION = "grok-onboarding-v1";

/** Our own lesson titles for the first slice; every link opens Grok Bot Class (deep links come later). */
export const GROK_LESSONS: readonly GrokLesson[] = [
  { id: "getting-started", title: "Getting started with Grok", url: GROK_CLASS_URL },
  { id: "prompts", title: "Writing clear prompts", url: GROK_CLASS_URL },
  { id: "research", title: "Researching with Grok", url: GROK_CLASS_URL },
  { id: "images", title: "Working with images", url: GROK_CLASS_URL },
  { id: "everyday", title: "Grok for everyday work", url: GROK_CLASS_URL },
];

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function grokOnboardingHtml(lessons: readonly GrokLesson[] = GROK_LESSONS): string {
  const links = lessons
    .map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" data-lesson="${esc(l.id)}">${esc(l.title)}</a></li>`)
    .join("\n        ");
  const checks = lessons
    .map((l) => `<li><label><input type="checkbox" name="lesson" value="${esc(l.id)}"> ${esc(l.title)}</label></li>`)
    .join("\n        ");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Grok Bot Class · NEXUS Prime onboarding</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #0b1220; color: #e6edf3; }
    main { max-width: 640px; margin: 0 auto; padding: 24px 16px 48px; }
    h1 { font-size: 1.5rem; margin: 0 0 8px; }
    h2 { font-size: 1.15rem; margin: 28px 0 8px; }
    a { color: #7cc7ff; }
    ul { padding-left: 20px; }
    li { margin: 6px 0; }
    #progress ul { list-style: none; padding: 0; }
    label { display: flex; gap: 10px; align-items: center; padding: 8px 0; }
    input[type=checkbox] { width: 22px; height: 22px; }
    .cta { display: inline-block; margin-top: 24px; padding: 12px 20px; border-radius: 10px; background: #e6edf3; color: #0b1220; font-weight: 600; text-decoration: none; }
    .cta:focus-visible { outline: 3px solid #00B4D8; outline-offset: 2px; }
    small { display: block; margin-top: 32px; color: #9aa7b4; }
  </style>
</head>
<body>
  <main>
    <h1>Learn Grok with Grok Bot Class</h1>
    <p>Free lessons on using the Grok AI assistant. Open a lesson, then tick it off below.</p>
    <section id="lessons">
      <h2>Lessons</h2>
      <ul>
        ${links}
      </ul>
    </section>
    <section id="progress">
      <h2>Progress Tracker</h2>
      <p id="progress-count" aria-live="polite">0 of ${lessons.length} done</p>
      <ul>
        ${checks}
      </ul>
    </section>
    <a class="cta" id="get-started" href="${esc(GROK_CLASS_URL)}" target="_blank" rel="noopener noreferrer">Get Started</a>
    <small>Grok Bot Class is an independent site and is not affiliated with xAI or NEXUS Prime. Progress is saved in this browser only.</small>
  </main>
  <script>
    (function () {
      var KEY = "grok-onboarding-progress";
      var boxes = document.querySelectorAll('input[name="lesson"]');
      var count = document.getElementById("progress-count");
      var done = {};
      try { done = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) {}
      function render() {
        var n = 0;
        boxes.forEach(function (b) { if (b.checked) n++; });
        count.textContent = n + " of " + boxes.length + " done";
      }
      boxes.forEach(function (b) {
        b.checked = !!done[b.value];
        b.addEventListener("change", function () {
          done[b.value] = b.checked;
          try { localStorage.setItem(KEY, JSON.stringify(done)); } catch (e) {}
          render();
        });
      });
      render();
    })();
  </script>
</body>
</html>
`;
}

export function grokOnboardingRoute(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    "X-Content-Type-Options": "nosniff",
  };
  return new Response(request.method === "HEAD" ? null : grokOnboardingHtml(), { headers });
}
