# Night check

`scripts/night-check.mjs` opens every screen of a local Harbor app (using `SCREENS` from `scripts/look.mjs`) on a phone-size viewport with made-up test data. It never hits a live address and files nothing.

## Usage

```sh
node scripts/night-check.mjs --out night-report.md
```

Needs `playwright-core` and Chrome, like `scripts/look.mjs`. Any URL passed with `--url` must be loopback (`localhost`, `127.0.0.1`, or `::1`). Outside addresses are refused with exit code `2`.

## Checks on each screen

1. `not-blank`: visible content renders.
2. `button-works`: the screen's tap target can be tapped.
3. `back-works`: Back navigation returns without error.
4. `signed-out-privacy`: no private marker text shows when signed out.
5. `no-side-scroll`: the page does not scroll sideways.

A fault counts only when it reproduces twice from two clean starts. The report shows at most one full fault (steps, expected, happened, picture) and counts any other reproducible faults by name only.

## Time limit and exit codes

The run stops after 15 minutes and lists any screens it did not reach.

- `0`: nothing reproducible found.
- `1`: a fault reproduced twice, with steps.
- `2`: the check itself could not run (never reported as nothing found).
