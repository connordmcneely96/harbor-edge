# Night check

`scripts/night-check.mjs` opens every screen of a local Harbor app (using `SCREENS` from `scripts/look.mjs`) on a phone-size viewport with made-up test data. It never hits a live address and files nothing.

## Usage

```sh
node scripts/night-check.mjs --out night-report.md
node scripts/night-check.mjs --screen Agents --out night-report.md   # one screen, to try a fault again
```

Needs `playwright-core` and Chrome, like `scripts/look.mjs`. It starts its own Harbor; an address passed with `--url` is refused with exit code `2`.

## Checks on each screen

1. `not-blank`: the screen shows what it is for, not only the tab bar.
2. `button-works`: the screen's own button opens it, and up to 12 other buttons each do something when tapped.
3. `back-works`: Back returns to the screen before, or closes what was opened.
4. `signed-out-privacy`: after the sign-in ends and the page reloads, nothing the member saw is still there.
5. `no-side-scroll`: the page does not scroll sideways.

A fault counts only when it reproduces twice from two clean starts. The report shows at most one full fault (steps, expected, happened, picture) and counts any other reproducible faults by name only.

## Time limit and exit codes

The run stops after 15 minutes and lists any screens it did not reach.

- `0`: nothing reproducible found.
- `1`: a fault reproduced twice, with steps.
- `2`: the check itself could not run (never reported as nothing found).

## Every night on GitHub

`.github/workflows/standing-checks.yml` runs this each night and `scripts/standing-page.mjs` keeps the result on one issue with the label `night-check`: a fault opens it, the same fault again changes nothing, and a clean run on every screen closes it. Nobody builds the fix until a person adds `train` and `ready`. On Mondays it also writes one page with the label `weekly-page`: what changed, docs that went stale, and rules for agents that need a look.
