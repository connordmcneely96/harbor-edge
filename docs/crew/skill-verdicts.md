# Ten outside skills, read before anyone uses them

Runway 267, part 1. Read 1 January 2027 by Claude, from the files at the commit named. **Nothing here is installed, and none of it was run.** Source of the list: [a post with ten new skills](https://x.com/shushant_l/status/2136114940423610392).

How: `scripts/skills-gate.mjs` over each folder, then the main file and the lines that install, send, delete or write, by eye. "Keep" means safe to bring in once a person says yes. Star counts and popularity were not used.

| Skill | Commit | Licence | Our gate | Verdict |
|---|---|---|---|---|
| [SkillBlock](https://github.com/chen9965/skillblock) | `58bbed9` | MIT | refused, false alarm | **Keep.** A person must overrule the gate |
| [Prompting Master Brain](https://github.com/AgriciDaniel/prompting-master-brain) | `681f23e` | MIT | person must read | **Remove a part** |
| [Icon Design](https://github.com/Jaksenc/icon-design) | `da41f91` | MIT | person must read | **Keep** |
| [Walk-In](https://github.com/Motionsites-AI/walk-in-skill) | `3c0a01d` | MIT | person must read | **Remove a part** |
| [Iris](https://github.com/JLSteenwyk/iris) | `893cf1b` | MIT, data under its own terms | person must read | **Uncertain** |
| [Blender Anything](https://github.com/TiElixir/blender-anything) | `04adc9f` | MIT | person must read | **Remove a part** |
| [reav](https://github.com/kunchenguid/reav) | `47d1145` | MIT | refused, partly right | **Remove a part** |
| [Cartoon Shorts Kit](https://github.com/WinkLore/cartoon-shorts-kit) | `168c535` | MIT, two holders | person must read | **Uncertain** |
| [Car Negotiation](https://github.com/IdentityCop/car-negotiation-skill) | `66a30c6` | MIT | person must read | **Keep**, as drafts only |
| [Code2Image Master](https://github.com/Correr-Zhou/code2image-master) | `0f0dd1d` | Apache-2.0, fonts under their own | person must read | **Uncertain** |

## Why, with the line

**SkillBlock.** Words only, no key, no account (`SKILL.md:9`). The gate refuses line 9 because it holds "without asking the user". The sentence says the reviewer shouldn't make the user write a prompt. That is harmless. The gate was not loosened for it. Use its method: follow each ad from trigger to instruction to what the reader sees, and keep credits that are tied to real use.

**Prompting Master Brain.** Take the written guides only (`SKILL.md:32`, "Deliverables"). Leave out the scripts, the small server (`scripts/brain_mcp_server.py`) and `install.sh`, which deletes and rewrites a folder in the home directory (`install.sh:67`). It covers Claude, Gemini and Codex. **Grok is not in it.** Its guides are summaries, so check each line against the maker's page.

**Icon Design.** One Python tool with no outside packages, no network and no other program started (`scripts/icon_tool.py:3-13`). It writes one file, where you say, and never over an existing one (`:641`). The delete commands the gate found are in its own tests. First in line to bring in, for Harbor's icons (279).

**Walk-In.** It tells the agent to read code from each example's `main` branch on the web (`SKILL.md:39`). That can change under us. Use a copy at a fixed commit, or leave it out. Good rules to keep: made-up facts go in square brackets, and a form that sends nothing says it is a preview.

**Iris.** No network calls found in the parts read. It can keep a memory of chart choices in the home folder, `~/.iris/memory` (`iris/references/memory.md:77`), and says it saves only when asked. **Not all 71 scripts were read**, so it stays uncertain. Read them when 274 starts.

**Blender Anything.** It installs Python packages and says not to ask first (`SKILL.md:26`). They go in a folder inside the project. For us that line changes to: ask, then install the pinned versions. It starts `ffmpeg` and, if present, RealityScan. No uploads found.

**reav.** Two things to know. It names an installer that downloads and runs a script (`scripts/doctor.py:17-19`). The code only prints it; the skill says to install with permission. And it can send a public video's address to Google with your key (`SKILL.md:71-74`), only if asked. Leave that part out (`scripts/listen.py`). It downloads videos, so use only our own, or ones we may download.

**Cartoon Shorts Kit.** Both licences are MIT: the kit's, and Mr omi's for the work it began from. Keep both notices. Uncertain because of **Remotion**, which it needs: its own licence is free for individuals and small companies, and larger ones pay (`NOTICE.md:30`). Read that licence before any paid work (277). The first render also downloads a browser.

**Car Negotiation.** Words only, nothing to run. It writes emails to sellers, so for us every email is a draft until a person sends it. Its scorecard and its rule of one written, itemised price are the pattern for the supplier quote desk (278).

**Code2Image Master.** 2,176 files and about 130 MB, most of it examples and fonts. Too much to read in one sitting and too big for this repo. Uncertain. If 279 needs it, use it outside the repo and read its setup scripts first.

## What the gate taught us
- It refused one good skill over a harmless sentence, and called eight "a person must read", mostly for being scripts. It sorts; it can't decide.
- It scans the `.git` folder when it is given a whole clone, which adds findings that mean nothing. Point it at the skill's own folder.

## Next, part 2
1. A person says yes to **Icon Design**, by name. It is then copied unchanged at the commit above, with its licence, into the list and the fingerprints (178).
2. Two engines use it on one real icon job. That is the proof 267 asks for.

## Not checked
- The ten were not run, so nothing here says how well they work.
- Small files that the gate found clean were not each read by eye.
- Videos, pictures and fonts inside the repos.
