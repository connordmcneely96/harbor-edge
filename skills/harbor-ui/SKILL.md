---
name: harbor-ui
description: Change how Harbor looks or behaves on the phone. Use before editing harbor-app/ or web-theme/, for any screen, sheet, gesture, animation, graph, offline or install work. Do not use it for changes only in src/ that no screen shows.
---

# Change Harbor's look

People open Harbor on an Android phone, installed from Chrome. No build step, no framework, no library.

## Steps

1. **Read `DESIGN.md`.** It wins over every guide and skill below.
2. **Look for a platform feature first.** Search `web-guides/` in this folder by words, for example `grep -ril "scroll-state" skills/harbor-ui/web-guides`. Each guide has the code, the mistakes to avoid, which browsers have it, and what to do in the ones that don't. Read it here. Don't run the upstream `npx` command: it fetches an unpinned package.
3. **Pick one skill for the job** in `.claude/skills/`: `gestures` for dragging, `emil-design-eng` for motion, `mobile-native` for anything that feels like a web page, `accessibility` for reading and reach. For a whole screen, use `impeccable` in its Operate mode; for a graph, `taste-data-picture`; to look something up, `ui-ux-pro-max`.
4. **Build it so an older browser still works**: `@supports`, or a check in code. Reduced motion turns movement off.
5. **Add your screen** to `SCREENS` in `scripts/look.mjs` if it is new. The `look` job then opens it on every pull request, small and with large text; read its table and its pictures.
   **Check it** at 360px and 390px wide: nothing runs off the side, every control is 44px, no page errors. Then feed it worst cases (`break-ui`) and read `review-rules/command.md`.
6. **Installed app**: a new file in `harbor-app/` joins the offline set by itself. For a change to `sw.js`, `pwa.js` or the manifest, run through `pwa-review`, and test opening with no signal and updating from the old version.

## Done when

`npm test` passes, the pull request has a phone-width picture, and it says what a person should try.

## Where the copies came from

| Folder | Source, pinned commit, licence |
|---|---|
| `web-guides/` | GoogleChrome/modern-web-guidance `f86bda736bdb4cf7391e097b74adb0c2c8b700d0`, Apache-2.0. Nine of its guide folders, unchanged |
| `review-rules/` | vercel-labs/web-interface-guidelines `434b7f91364665f2f733b310ec54809bf8f37937`, MIT, unchanged |

To update, copy again from a newer commit and change the pin in the same pull request.
