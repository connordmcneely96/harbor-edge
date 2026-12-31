---
version: alpha
name: Harbor Night
description: A phone-first control room for two people. Calm surfaces, plain words, colour only where it means something.
colors:
  ground: "#08141d"
  surface: "#0f1e29"
  raised: "#172b39"
  ink: "#eaf2f2"
  muted: "#9db3bc"
  line: "#223947"
  line-strong: "#5a7686"
  signal: "#ff7a45"
  on-signal: "#1a0e08"
  brand: "#5fc4ae"
  lamp: "#f7c948"
  danger: "#ff8a8a"
  graph-done: "#2ba58c"
  graph-built: "#3987d5"
  graph-doing: "#c98a12"
  graph-left: "#2c4555"
typography:
  screen-title: { fontFamily: Big Shoulders Display, fontSize: 32px, fontWeight: 800 }
  headline: { fontFamily: Big Shoulders Display, fontSize: 72px, fontWeight: 800 }
  number: { fontFamily: Big Shoulders Display, fontSize: 30px, fontWeight: 800 }
  heading: { fontFamily: Instrument Sans, fontSize: 20px, fontWeight: 600 }
  body: { fontFamily: Instrument Sans, fontSize: 16px, fontWeight: 400 }
  label: { fontFamily: Instrument Sans, fontSize: 13px, fontWeight: 500 }
  id: { fontFamily: Azeret Mono, fontSize: 13px, fontWeight: 500 }
rounded: { control: 10px, card: 16px }
spacing: { gap: 12px, edge: 16px }
motion:
  press: { duration: 150ms, timingFunction: "cubic-bezier(.2,.8,.2,1)" }
  screen: { duration: 240ms, timingFunction: "cubic-bezier(.2,.8,.2,1)" }
  sheet: { duration: 320ms, timingFunction: "cubic-bezier(.2,.8,.2,1)" }
  graph: { duration: 500ms, timingFunction: "cubic-bezier(.2,.8,.2,1)" }
---

# Harbor's look

For anyone, person or agent, who changes `harbor-app/`. The tokens live in `harbor-app/app.css`; keep the two in step. `AGENTS.md` wins over this file.

## Overview

Connor and Kurt open Harbor on a phone, often in the dark, to answer three questions: how far along are we, what needs me, what is moving. Each screen leads with one of them. The brand is a harbor at night: deep water, one orange signal light.

## The harbor picture

The top of the Bridge is the brand drawn from live numbers (`scene.js`). It is the only picture in the app.

- The water is how much of the Harbor MVP is built. The beacon is lit only when something needs a person. A boat is a build under way, three at most. The colour of the sky and the paint on the boats are the same number as the water: night blue at 0%, teal at 25%, violet at 50%, coral at 75%, a gold sunrise at 100%. The clock only makes it a little brighter or darker. When progress can't be read the sky follows the clock alone.
- Every fact in the picture is also in words. If a number is unknown, the picture does not claim it.
- The headline is the answer to "what needs me", in five words or fewer. One orange button does it.
- It rests after twenty seconds, stops off screen, and is a still picture under reduced motion.
- Never add an object that has no number behind it.

## Colors

- Three solid steps: `ground` behind, `surface` for cards, `raised` for what is selected. No blur, no glow. The bottom bar is the one exception, because content scrolls under it.
- `signal` orange marks the one thing to tap. At most one per view.
- Amber means waiting on a person. Red means failed. Teal means live.
- Graph colours are for marks only. They pass a colour-blind check on `surface`. Text next to them stays `ink` or `muted`.

## Typography

- Big Shoulders Display for screen titles and headline numbers. Everything else is Instrument Sans.
- Azeret Mono for sprint and tracker IDs only.
- Sentence case. No all-caps labels. Nothing under 12px. Fields are 16px, or the phone zooms.
- Numbers use tabular figures.

## Layout

- One column on a phone, 16px edges. A list is one surface with hairlines between rows, never a stack of boxes. No outline around a surface; a step of tone does it. No card inside a card.
- What needs a person comes before what is only good to know.
- Five tabs, never six. A new screen opens from a tab that exists, with a full-width card people can see, not a floating button.

## Graphs

- Print the numbers with the bar. A colour never carries meaning alone.
- Four piles, always in this order: Done, Built, In progress, Left. Done means a person saw it work.
- Unknown is written as unknown. Never draw a guess, an estimate or a zero in its place.
- Bars start at zero. Say how fresh the data is.

## Motion

- Press feedback is a 2% shrink. Graphs move when their numbers change. Nothing else moves by itself, except the harbor picture.
- A screen change slides 28px the way you are going: deeper or to the right is forward. The bottom bar holds still.
- Detail opens in the one bottom sheet (`sheet.js`): Back, a tap outside, a pull down and Close all put it away. Never a second sheet on top.
- Everything stays still under reduced motion.

## The installed app

- It opens at once with the last numbers, marked "Updating". It opens with no signal, marked "Offline". An old number is never shown as live.
- A new version waits until a person taps, or until nothing is under way.
- Fonts, icons and code are served from Harbor. Nothing loads from another company's server.
- Use what the browser has before writing code for it, and say what happens where it is missing.

## Acting

- A person decides where they are reading. The Decide deck shows a card's own words and its real buttons; the vote is theirs, through Rowboat.
- A swipe moves; it never decides. A decision can be undone for five seconds before it is sent.
- One orange button when there is one way forward. With two ways to build, neither is pushed.
- Nothing typed is lost: a draft stays until it is sent, and a failure says so and keeps the text.
- Merge is offered only to people on the merge list, only when nothing blocks it, and takes two taps. The second button says what it will do. When it is blocked, say why and lead to GitHub.

## Text size

- Text sizes are in rem and the root size belongs to the phone. Never set a text size in pixels, or a fixed height on something that holds words.
- Check a new screen at 200%: nothing cut off, nothing sideways. Labels in the tab bar stop growing at the width of a tab.
## Reading a change

- One order: what it says, what to look at first, the change, its tests, the rest. "Look at these first" lists facts read from the files; it never calls a change safe.
- A note opens where it was tapped, and all notes are sent together. Notes stay on the device until they are sent.

## Later

- Putting a card off is one person's own. It decides nothing, hides it from nobody else, and leaves the count.
- The list is ordered by what holds others up: specs, then priority, then the longest wait.
- What was put off stays in sight under "Later", with the time it comes back.

## Conversations

- Flat messages, one per person run, a face with their initial. No bubbles.
- A stray tap never decides a build. Build buttons open the Decide deck. The reactions offered are the ones Harbor's agent ignores; ✅ 👍 🚀 and any other are shown, never tappable.
- Nothing is redrawn unless something changed, so a reader keeps their place, their selection and their half-typed text.
- Read marks are Rowboat's: read in one place, read in both.

## Watching work

- The Agents screen shows a run's own checklist, in its own words. No percentages, no guessed time left.
- An agent is working, asked, no answer, ready, or on its own (Harbor can't see it). "Ready" only means Harbor knows of nothing wrong.
- When Harbor can't see something, it says which side it can't see.
- Stopping a run takes two taps. Lists refresh by themselves; a half-typed message is never cleared by it.

## Day

- Same shapes, the kit's Day colours. The harbor picture keeps its night sky in both looks, and its text stays light.

## Do and don't

- Do give every control 44px and an answer to the finger (`:active`). Put `:hover` behind `(hover:hover) and (pointer:fine)`.
- Do write what happened and what to do next in an error.
- Don't put a coloured bar down one side of a card. Tint the tag, or colour the whole border.
- Don't use emoji as icons in new screens. Draw a 1.8 stroke SVG like the tab icons.
- Don't cut off text people compare: numbers, names of apps, counts. Let it wrap.

`npm test` checks the sizes, the hover rule, the side bars and the blur.
