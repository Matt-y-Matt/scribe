# Notes

Working notes: what is known, what is not verified, and what is still open. Decisions go in `docs/DECISIONS.md`.

## M0 — Repo, tooling, fixtures (2026-11-17)

### Gate results
- `pnpm check && pnpm test`: green locally (Linux cloud session). 48 TypeScript tests, 3 Rust tests. Windows CI: green from run 3 (see "CI on Windows" below).
- `pnpm replay fixtures/meeting-custore-weekly.jsonl --speed 10`: 46 segments, 381.2 s of meeting in 38.1 s.
- `pnpm screenshot`: writes `home-empty.light.png` and `home-empty.dark.png`; reviewed against UI_SPEC §1, §3.1 and §5.

### CI on Windows
- Run 2 (`7b04e91`): `pnpm check` green, vitest green, then `cargo test` failed at load with `STATUS_ENTRYPOINT_NOT_FOUND` (0xc0000139). Cause: Tauri imports Common Controls v6 functions, and tauri-build links the manifest that requests them into the app binary only (`embed_resource::compile` → bins), so no test binary that links Tauri can start.
- Fix: `src-tauri/build.rs` builds with `WindowsAttributes::new_without_app_manifest()` and has the linker embed `src-tauri/windows-app-manifest.xml` into every artifact (`/MANIFEST:EMBED`). Tauri's own `build.rs` does the same for its tests. CI also builds the app executable and checks it stays up for 8 s.
- Run 3 (`4978088`): green on `windows-latest`. `pnpm check`, `pnpm test` (48 TypeScript, 3 Rust) and the start-up smoke test all passed, so the fix holds.
- Stable cargo on CI warns that `tauri-plugin-sql` and `tauri-plugin-global-shortcut` are unused dependencies. Expected until M2 and M3 register them.

### Verified on the reference PC (2026-11-17, Ryzen 5 2600, RTX 3070, Windows 10)
- `pnpm install`, `pnpm check`, `pnpm test` and `pnpm tauri dev` all passed. The Scribe window opens on Home.
- The window stops shrinking at the 1280 × 800 minimum, and the app follows the Windows dark-mode setting.
- `pnpm install` failed once while pnpm switched itself to the pinned 10.28.0; a retry worked with no changes.
- Commands must be run from `C:\dev\scribe`. From any other folder pnpm reports `Command "tauri" not found`.

### Not verified
- Settings persistence through `tauri-plugin-store` (`src/lib/settings.ts`) is unit-tested with a mock only. Nothing in the UI writes a setting yet, so no store file exists on the PC.

### First run on the Windows PC
1. `pnpm install`
2. `pnpm exec playwright install chromium` (once; `@playwright/test` is pinned to 1.63.0)
3. `pnpm check && pnpm test`, then `pnpm tauri dev`

### Things M0 left deliberately unfinished
- The **New meeting** button does nothing: the Pre-meeting sheet it opens belongs to no milestone yet (L3 below).
- There is no theme control in the UI. The app follows the OS until Settings exists; `setThemePreference()` in `src/lib/theme.ts` is ready for it.
- The app icons are the template's placeholders (`src-tauri/icons/`).
- `tauri-plugin-sql` and `tauri-plugin-global-shortcut` are dependencies but not registered; M2 and M3 wire them.
- No `playwright.config.ts` yet: M0 has screenshots but no Playwright tests. M1 adds both.

### For the next session
- **shadcn registry is unreachable from the cloud environment** (`ui.shadcn.com` is not on its network allowlist). M1 needs several components. Either allow that host for the environment, or run `pnpm dlx shadcn@latest add <component>` on the PC. `components.json` is already in place.
- eslint is on 9.x, as the template pinned it; npm now marks 9.x unsupported. Moving to 10 needs the React plugins checked first.
- Local `cargo clippy` / `cargo test` on Linux need `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev`. They are not part of the Windows build.
- The replay sink only receives `segment:final`. With finals alone the engine cannot tell a long utterance in progress from silence, so the "silence ≥ 2 s" trigger needs either the utterance start time or a VAD event (see G3).

## M1 — Map engine on replay (2026-11-17)

Built on the reference PC, in the order of the approved plan below, one commit per step.

### Gate results
- `pnpm check && pnpm test`: green on the PC. 192 TypeScript tests, 3 Rust tests.
- `pnpm e2e`: 13 Playwright tests green (Chromium, 1280 × 800).
- Windows CI: green on run 7 (`3234134`, the nine M1 commits, first run with the Playwright step) and run 8 (`f5c59d8`, the local-model work).
- **Golden replay, MockProvider** (`pnpm golden --provider mock`, and `src/engine/golden/golden.test.ts` in CI): **PASS**. Topic coverage 5/5 (CLA 14/15, suppliers 6/6, designer 6/6, aircon 3/3, pop-up 1/1). Card match 17/17 (100%). Wrong owners 0. Both pins suggested and pinned at the end. Never rules: 0 violated. 8 runs, none skipped, none overlapping. The mock's ops are written by hand against the transcript, so this score checks the engine and the scoring, not a model.
- **Golden replay, Ollama `qwen3.5:4b`** (`pnpm golden --provider ollama`, local, Ollama 0.40.16 on the RTX 3070, reasoning off): **PASS at 10×, four runs out of four.** Topic coverage 5/5 (CLA 12–13/15, suppliers 6/6, designer 6/6, aircon 3/3, pop-up 1/1). Card match 15/17 (88%). Wrong owners 0. Both pins suggested and pinned at the end. Never rules: 0 violated. No op dropped, no run failed; a run takes 2 to 6 s. The two cards it misses are the 3.50-a-name decision (it writes a note) and Matt's "message the landlord" action (it cites `s045`, not `s046`).
- **The same model, paced** (`--paced`: each run gets exactly one trigger's batch, as in a live meeting): **PASS, two runs out of two (2026-11-18).** Topic coverage 5/5 (CLA 12/15), card match 15/17 (88%), wrong owners 0, both pins, never rules 0; 8 runs, none failed. Until 2026-11-18 this failed on one wrong owner: "Matt: send the drafted options to UDO" on `s027`, where Matt says "draft the two options for UDO and I'll send it". The model was reading the transcript correctly and the answer key had only Zach's action there. Matt accepted the card, and the key now lists it under `also_accepted`: allowed, not required, so the card-match count is still out of 17 (DECISIONS, 2026-11-18). At 10× the batches fall differently and the model does not write that card.
- Which two cards the local model misses varies from run to run. Matt's "message the landlord" action is missed every time; the other is the 3.50-a-name decision or, once at 10× on 2026-11-18, Ant's "vector logo and mockups" action.
- **Anthropic Haiku: not run.** No key was set, by choice: the local model is the default and meets the gate. `pnpm golden --provider anthropic` is ready for the day it is wanted.
- Viewport: the transform is unchanged after 20 card inserts (Playwright), and after a card drag.
- `pnpm screenshot`: `live`, `live-ghost`, `live-unplanned`, `live-zoomed-out` in light and dark, reviewed against UI_SPEC §2 and §5.

### Not verified
- The Anthropic provider has not made a real call (see above). Neither has Ollama's `ops` protocol on a model large enough to follow it.
- The golden pass on the local model rests on one fixture, and its prompt's three examples come from that fixture (BUILD_PLAN asks for that). It says the engine and the model can do this meeting, not any meeting.
- The live screen has been opened in Chromium (Playwright) only, not inside the Tauri window. `pnpm tauri dev` still opens on Home, and nothing in the app navigates to the live screen yet.
- `structurer.worker.ts` has never run as a real Web Worker. Both ends of its protocol are tested through an in-memory port.

### Built differently from the spec, for Matt to confirm
- **A topic that grows pushes the topics below it down.** TEST_PLAN §2 says no topic node changes position unless the user drags or presses `T`. With topics stacked in a column and cards arriving, the only way to keep that literally is to let topics overlap. What is guaranteed and tested: the viewport never moves, a grown topic moves only the topics under it in the same column and by exactly its growth, and a dragged topic stays put until tidy (DECISIONS, 2026-11-17).
- `Esc` dismisses a ghost only while that ghost has focus. There is no global "cancel ghost" key, because a dismissal is remembered for the rest of the meeting.

### Things M1 left unfinished
- No UI to edit a card (change kind, owner, due text) or delete one. The engine has `editCard` and `deleteCard`, both undoable; PRD F4.6 needs the controls.
- A click on a card does nothing yet. It seeks the timeline in M2.
- The fixture transcript and the mock ops are bundled into the app, because the `?screen=` states are part of the app build. `vite build` warns that the main chunk is over 500 kB.
- A few "ResizeObserver loop completed with undelivered notifications" errors still reach the dev console when a column re-lays itself out. They are harmless; the Playwright tests ignore that one message.
- The right-hand column below the Pins rail is empty until the scribe panel (M3).

### What it took to get a 4B local model through (2026-11-17)
- First run: every call failed with no output. Ollama loads a model with a 4,096-token context unless told otherwise, and its OpenAI-compatible endpoint cannot be told. The provider now uses Ollama's native `/api/chat` with `num_ctx` 16,384.
- With the full op protocol the model scored 24% to 71%. Its content was right; it lost cards by leaving out the topic, inventing topic ids, and mixing up header ids that differ in one character. Three changes fixed that: the model sees short aliases (`H1`, `T3`) instead of ULIDs; a topic may be named by title; and a local model gets the card protocol (`src/engine/providers/cards.ts`, prompt `structurer-cards.md`), in which it goes through the new segments one by one, says whether each is new, a recap, the agenda or neither, picks the header from a fixed list and names the topic. The engine builds the ops from that. That took it from 71% to 88%.
- Reasoning on (`--think`) is not usable live on this PC: runs took 11 to 178 s and one ran out of context.
- A failed run used to put its segments back out of order, and a failure on the last run of a meeting was never retried. A run is now tried twice, and a batch is always in meeting order.
- `@ai-sdk/openai-compatible` is no longer used by any code. It stays for the OpenAI-compatible provider PRD F12.2 lists.

### For the next session
- Ollama is installed on the PC (winget, per-user) with `qwen3.5:4b` pulled (3.3 GB). `pnpm golden --provider ollama` checks both and says what is missing.
- `pnpm golden --trace <file>` writes each run's input and raw reply as JSON lines; that is how the protocol problems above were found.
- The structurer prompt has three examples taken from the golden fixture itself (BUILD_PLAN asks for that). A second fixture would show whether the prompt generalises.

## M1 — approved plan (2026-11-17)

Approved by Matt. Build on the reference PC in a fresh session, in this order, one commit per step, `pnpm check && pnpm test` before each. Scoring rules are in `docs/TEST_PLAN.md` §2; the answers behind them are in `docs/DECISIONS.md`.

1. **Engine model and op log** — `src/engine/model.ts`, `store.ts`. Types for topics, cards and suggestions; in-memory store with undo/redo 50 deep behind a persistence adapter (SQLite replaces it in M2). Tests first.
2. **Apply rules** — `apply.ts`, `owner.ts`. Validate ops with zod; drop anything that deletes or renames (logged, never applied); drop `add_card` with no `segment_ids`; resolve `tmp_key`; put off-agenda topics under "Unplanned" with a `suggest_pin`; match owners by Jaro-Winkler ≥ 0.8 or leave blank; dedupe by segment coverage. Tests first, including the list in TEST_PLAN §3.
3. **Structurer loop** — `trigger.ts`, `structurer.ts`, `structurer.worker.ts`, `prompts/structurer.md`. Triggers measured on the meeting clock; one run in flight; latest queued. The replay harness (`src/engine/replay/`) feeds it through `SegmentSink`.
4. **MockProvider and golden test** — `fixtures/meeting-custore-weekly.mock-ops.json`, with each canned op keyed by the segments it cites so that batching cannot change the result. Scoring in `src/engine/golden/score.ts`, test in `src/engine/golden/golden.test.ts` (tests sit next to the code; BUILD_PLAN and TEST_PLAN name other paths and should be corrected to this one).
5. **Real provider** — Ollama (OpenAI-compatible) and Anthropic behind one interface on the Vercel AI SDK. `pnpm golden --provider mock|ollama|anthropic` prints the score. Use Ollama if `http://127.0.0.1:11434` answers, otherwise ask Matt for an Anthropic key (Haiku). Only the fixture is ever sent.
6. **Map UI** — `src/screens/live/`. React Flow with header columns as group nodes, topic nodes that render their cards as rows (cards are not React Flow nodes), ghost suggestions with Accept / Dismiss, the Unplanned column, minimap, fit, tidy, zoom collapse below 0.7. dagre layout; a dragged node keeps its place until tidy. No auto-pan, no auto-zoom.
7. **Pins rail** — pin, revisit and schedule actions; the `P` key pins the active topic.
8. **Playwright tests** — `playwright.config.ts`, `e2e/`. Viewport transform unchanged after 20 inserts; ghost accept and dismiss; drag a card between topics; undo. Add them to CI (`pnpm exec playwright install chromium` first).
9. **Screenshots** — add `live`, `live-ghost`, `live-unplanned`, `live-zoomed-out` to `src/screens/screens.ts`; review light and dark against UI_SPEC §2 and §5.

Out of scope for M1: status strip, transcript panel, timeline, scribe panel, SQLite, anything audio. The live screen shows the map and the Pins rail only.

New dependency: `lucide-react` (ISC) for card-kind icons. Build the "⋯" menu on `@base-ui/react`, which is already installed; if a shadcn component is added instead, restyle it to the tokens (CLAUDE.md §Conventions).

Done means the M1 gate in BUILD_PLAN: golden replay ≥ 80% card match, 5/5 topic coverage, 0 wrong owners, both pins, with the mock in CI and with one real provider; the score for each provider recorded in this file; `live.png` and `live-ghost.png` shown to Matt.

## After the first real call — note-taker and summary (2026-11-20)

Matt recorded a real 31-minute Discord call on 2026-11-19 (two people, no agenda, headphones that leak into the microphone) and found the notes and the summary poor. This section is what was found and changed. The meeting's content is not in the repository; `pnpm notes <transcript.jsonl>` replays an exported transcript through the note-taker and the summary on the Ollama of this PC, for reading.

### What the recording showed

- 492 transcript lines in 31 minutes: the cutter ends a line at 0.7 s of silence, so the median line was 4 to 5 words; 217 lines had three words or fewer and 111 were only filler.
- The note-taker wrote a card per line: 85 cards, 82 of them notes, 2 decisions, 1 action. Each cited exactly one line. Mis-heard words were noted as said; some lines were noted twice.
- Every line was labelled `Room` or `System audio`, so no action could have an owner.
- With no agenda every topic was off the agenda, and each raised a pin suggestion: 8 topics, 8 suggestions.
- The summary presets list decision and action cards and nothing else, so the summary was three lines.
- Speech recognition ran at 0.63 of real time (bench: 0.16 to 0.21), with a median latency of 2.2 s, 8 s at the 95th percentile and 15 s at worst. The echo guard dropped 6 lines; the microphone still carried the other side's voice, mostly as garbled fragments.

### What changed

- **Turns** (`src/engine/turns.ts`). Before a model reads the transcript, filler-only lines are left out, a microphone line that repeats what the PC was playing is left out, and one speaker's lines across pauses of up to 2 s are joined, up to 60 words. Behind a microphone the core cannot name (`Room`, `System audio`) only pauses up to 1 s join. A card cites every line of its turn. The recording's 492 lines are 214 turns. The transcript itself is untouched.
- **Speaker names** (`src/engine/speakers.ts`). On a call the microphone is the first person on the meeting's list; with exactly one other person listed, the system audio is that person. The Pre-meeting sheet says to put yourself first. Only the note-taker and the summary see the names.
- **Written summary** (`src/engine/written-summary.ts`, the Written option on the end screen). The model takes notes on each stretch of about 700 words, then writes topics, open questions and a gist from those notes. Decisions and actions come from the notes as written, after the ticked cards; the writing step never rewords them. A deadline is kept only if its words were said in the meeting. The first time a meeting is wrapped up this runs by itself and the preset stands until it is done; if Ollama does not answer the panel says so and keeps the preset.
- **Repeats and pins** (`src/engine/apply.ts`). A card that shares 75% of its words with a card of the same kind in its topic is dropped as a duplicate. A meeting with no agenda raises no pin suggestions.
- **Rules for broken speech** (`LIVE_RULES` in `src/engine/providers/cards.ts`). A live meeting's requests end with a short section: write a card only for what can be said in a line that stands by itself, never copy a word that makes no sense, a request belongs to the person asked, `Room` is not a person. Live requests also get an `unclear` segment type.

### On the recording, with `qwen3.5:4b`

- Live notes: 85 cards → 47, in 15 topics, 0 pin suggestions, the one action given to the right person. Still wrong: a few garbled lines are noted as said, 15 topics is too many for half an hour, and it marked no decisions (the notes taken during the call had 2).
- Written summary: 6 requests, about 60 s. It gets the meeting's subjects, the main decision and the timeline right in most runs. It is not stable from one wording of the prompt to the next: across four runs it once moved a date by three weeks (before the two-step design), dropped a decision the live notes had, and gave an action to the wrong person. That is why the ticked cards lead its lists, and why the panel says to check names, numbers and dates.

### Golden test

- Unchanged system prompt, new code: mock 17/17; Ollama `qwen3.5:4b` paced 5/5 and 16/17, at 10× 5/5 and 14/17. Both pass.
- **The rules for broken speech are not in the system prompt, and the golden test does not cover them.** Six wordings of them were tried in `structurer-cards.md`. With all of them the model filed the artwork talk under the wrong header and CLA coverage fell from 12/15 to 8–11/15, a fail; one wording passed paced and failed at 10×. A 4B model's filing of a clean transcript changes with almost any sentence added to its prompt. So the prompt is as it was, and the rules go at the end of a live meeting's message only (`liveSpeech`), which the fixture replay does not set. A second fixture made of broken speech is what would test them.

### Not verified

- None of this has run inside the Tauri window. The engine parts ran against the real Ollama from `pnpm notes` and `pnpm golden`; the end screen ran in vitest and Playwright with a fake model.
- One recording. The numbers above are that call's.
- A room with several people behind one microphone: turns there join lines only across the shortest pauses, and no real room has been recorded yet.

### Left for later

- The headphone leak is still in the transcript. Only near-verbatim repeats are kept from the models; half-cancelled echo is not, and telling it from a quiet talker needs the audio (see `audio/echo.rs`).
- Speech recognition at 0.63 of real time during the call, against 0.16 to 0.21 in the bench: not looked into.
- The summary's actions that are not cards are not on the end screen's lists and get no draft. Turning them into cards for the host to tick is the next step.
- A larger local model for the summary only. `qwen3.5:9b` is 6.6 GB at q4_K_M (ollama.com, 2026-11-19), borderline on the 8 GB card; the summary does not have to be fast. Tried the same day: see the next section.

## The map as a board, and the 9B model (2026-11-20)

Matt's screenshots of the Edwin call's map: fifteen topics in one long column, each asking to be pinned, and one wheel notch out emptied every topic to a count. He asked for new topics to open beside the others, for off-agenda and pinned topics to look different, and for whatever models the notes and the summary need.

### What changed

- **Off the agenda, topics sit side by side** (`layout.ts`). Agenda headers stay columns with their topics stacked; the off-agenda area lays each topic out as a column of its own, left to right in the order they came up. Nothing is to the right of that area, so a new topic there moves nothing. With no agenda that area is the whole board and is titled "Topics".
- **Its own colour** (`--aside`, `--aside-soft` in `tokens.css`). The off-agenda area, pin suggestions and pinned markers are violet. With no agenda nothing is marked, since nothing is off it.
- **Zoom.** Cards collapse to counts below 0.5, not 0.7: the map opens at 0.8, and one notch went under 0.7. A click on a collapsed topic brings it up at 0.9.
- **Rebuild notes** (status strip, review only). Takes out every card the note-taker wrote, every suggestion and every topic left empty, then plays the transcript through the note-taker as it is now, one trigger's lines per run. Cards a person added stay. An engine card the host edited goes too: cards do not record who last touched them. The clearing is one undoable step (`clear_notes`).
- **The summary uses `qwen3.5:9b`** when it is pulled, and the note-taker's model when it is not.

### `qwen3.5:9b` against `qwen3.5:4b`, on the Edwin recording

- Summary: the 9B kept the launch date (5 December), the delivery dates (the 15th to the 21st) and the two decisions right, and named the upload and timeline disagreements as open. It wrote no actions, where the 4B wrote two wrong ones. 476 s for 31 minutes of talk, against about 60 s; Ollama put 5.2 GB of its 6.2 GB on the GPU and the rest on the CPU.
- Live notes: 778 s for the call's 62 runs, so about 13 s a run, fast enough. But 75 cards against the 4B's 47, still garbled dates ("If done by 28th"), and on the golden fixture paced 5/5 and 14/17 (82%, a pass but under the 4B's 88–94%); at 10× a run timed out and it failed. **The live note-taker stays on the 4B.**

## Handy's speech model against Parakeet (2026-11-20)

Matt asked whether Qwen3-ASR, which Handy uses for his dictation, hears better than Parakeet. `src-tauri/examples/compare_stt.rs` cuts a stretch of a recorded meeting into utterances as a meeting would and transcribes each with both. Model: sherpa-onnx's `sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25` (1.0 GB unpacked, downloaded to `C:\dev\asr-test`, outside the app); the crate already supports it (`OfflineQwen3ASRModelConfig`). Its licence was not checked. Audio: the Edwin call, 19:30 to 25:30, both channels; 82 utterances, 288 s of speech.

- **Full sentences: Qwen3 is clearly better.** "Indo side" where Parakeet wrote "indoor site" (they mean the Indonesian factories), "tech, lah" where Parakeet wrote "Tecla" (the thing holding them back is the tech), "Chinese New Year" for "high cost chin years all", "we pushed back again", "vet the code", "a damn big PDF", "Christmas, they can"; it keeps "lah" and punctuates. Both still wrote "fifty December" once.
- **Short or unclear clips: Qwen3 is much worse.** On about 20 of the 82, mostly under 2 s, it wrote Chinese ("对呀，对呀", "我给你摸摸") or something unrelated, where Parakeet wrote the right short line ("Yeah.", "You can only make it by January."). The sherpa-onnx config has no language setting to stop that.
- **Speed: Qwen3 is 3.5 to 4 times slower.** At 4 threads on an idle PC, real-time factor 0.70 (system audio) and 0.98 (microphone) against Parakeet's 0.20 and 0.27. During the call Parakeet itself ran at 0.63 with Ollama busy, so Qwen3 would fall behind live.
- Handy's case differs: dictation is one person, close to the microphone, in whole sentences, which is where Qwen3 is strong.

Matt chose (2026-11-20, "Yes, build it"): Parakeet live, and a Qwen3 pass over the recording after Stop.

## The transcript clean-up after Stop (2026-11-20)

- **The model** is in the catalogue as `qwen3-asr-0.6b-int8` (987 MB, Apache-2.0 upstream at QwenLM/Qwen3-ASR), downloaded from Hugging Face `csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25` at a pinned commit like the others, every file checked by SHA-256. Its tokenizer is a folder of three files, so the downloader now makes folders inside a model's. It is marked not live: Settings → Speech lists it under "Clean-up after the meeting", with no radio.
- **The pass** (`session/cleanup.rs`, command `clean_transcript`, event `transcript:cleanup`): every line of the transcript is heard again from the recording, at the live line's own times plus 150 ms either side. The new text replaces the old only when the line is at least 2 s long, the new text has no Chinese, Japanese or Korean characters, and it has no more than 5 words a second plus 2. Spelled-out letters are joined ("S V G" → "SVG", "P N G P D F" → "PNG PDF"). Lines keep their ids and times, so cards still point at them; the old text is kept in `segments.live_text` (migration 3), and the meeting gets `cleaned_at_ms`. Refused while a meeting is recording.
- **When it runs:** by itself the moment a meeting stops, if the model is installed. The end screen says how far it has got, and the written summary waits for it. A meeting recorded before the model was installed has a **Clean transcript** button in its status strip; once cleaned, **Rebuild notes** writes the map again from the cleaner text.
- **A bug it turned up:** the first open of a database after migration 3 crashed reading `SELECT * FROM segments` (sqlx: "the len is 9 but the index is 9"). The segment and meeting queries now name their columns, and a test upgrades a schema-2 file through a four-connection pool, cleans it, and checks the kept live text and the search index.
- **Points from the M2 session, and where they stand:** the clean-up model is loaded on its own and dropped after, so Parakeet stays in the session's cache; a meeting being cleaned cannot be deleted (`busy`); lines are re-heard at their saved times per source, so echo the live path dropped stays dropped; everything is written in one transaction, so a kill leaves the transcript as it was. **Not done:** there is no Cancel. The pass runs to the end once started (about 11 minutes for a 31-minute call); quitting the app stops it and writes nothing. It uses `default_threads()` even if a new meeting starts meanwhile.
- **Dry run on the Edwin call** (`clean_meeting` on a copy of the database): 492 lines, 648 s, 196 lines heard differently, of which the final rules keep 156 and refuse 39, nearly all made up or leaked through the headphones. Some kept lines still carry a made-up ending ("…start targeting Australia. You know this is a long, far way back, right?"); the live text is in `live_text`.

## The summary, downloads, search and playback (2026-11-26)

After two real calls on 2026-11-26 ("Kang and his role and position", 16 min; "kang kpi and indo hiring reminder", 19 min), Matt said the summary still sucked, there was no way to download the transcript or summary, no way to search what was said, and no way to pause a playback.

- **Why the summaries were bad:** neither meeting had a written summary saved; both held the one-line "Decisions & actions" preset. The written summary ran inside the end screen's summary panel, so leaving that screen threw the model's work away, and the preset the panel had already saved stood. It now runs in `src/lib/jobs.ts`, outside any screen: it saves the summary itself when it is done, a second ask joins the one under way, and typing over it or picking a preset calls it off (nothing is saved then).
- **Progress:** a bar with the share done and the time left (from how long the finished requests took; the request under way never fills past nine tenths of itself), on the end screen and on Home (under the meeting's row in the list and on the selected meeting). The transcript clean-up has one too, fed by the core's `transcript:cleanup` events for as long as the app is open.
- **Speed:** the summary's requests now use an 8k context (16k past ten stretches, about fifty minutes). On the 16-minute Kang call the 9B went from 180 s to 108 s with the model loading first, and 45 s with it already loaded; the 19-minute one took 68 s. `ollama ps`: 12% CPU / 88% GPU at 8k against 16% / 84% at 16k on the RTX 3070.
- **What it writes now:** Summary, Key points (new), Decisions, Action items (as `- [ ]` boxes), Open questions, then Discussion by topic. Points are short, one fact each, said directly ("Margins are about ten dollars a piece", not "The team discussed margins"). With nobody listed on the meeting (Start now), an action's owner may be a name said in the transcript (checked against it, at most three words, never "the team" or a pronoun); before, every action of such a meeting came out "No owner". Garbled words are no longer quoted with a note that they were misheard.
- **Still weak:** names the speech model hears two ways become two people ("Kong" for Kang). On a call with nobody listed, an action said by the person at the PC has no owner, since the transcript only says "Room". Listing the people before the meeting fixes both.
- **Downloads:** the end screen has **Transcript** (every line, `[mm:ss] Speaker: text`, as .txt) and **Download** (the summary as .md); Home has **Summary** and **Transcript** on the selected meeting, and **Write summary** / **Write it again**, which runs the same job without opening the meeting.
- **Search:** the end screen has a box that searches what was said (the core's full-text search); a line found plays on from there. The map's search button now says "Search Ctrl K" instead of being a bare icon.
- **Playback:** a bar with what is playing, **Pause** (or Esc), **Play** to go on, and × to put it away, over the timeline on the map and at the foot of the end screen, which had no way to stop a playback at all. Playing part of a meeting while it is being recorded pauses the recording first, so the room hears it without it being recorded and transcribed again, and resumes it 0.4 s after the playback stops (a seek stops and restarts the playback, so it waits to be sure). A recording the host paused stays paused. On a call, the other side hears the playback only if the call app shares the PC's sound.
- **Not verified in the app window:** the screens were checked under `vite dev` with the fixtures, and the progress bars with a job put in by hand; the summary job against Ollama was run from `pnpm notes`, not from the app.

## Playback that froze, and importing a recording file (2026-11-26)

Matt: playing back part of an old meeting did nothing, the bar did not move, the time did not tick and no sound came out; and he asked for a place to throw in audio recordings and get a transcript and summary.

- **Why playback froze:** the app log has Windows saying "The requested device is no longer available" at 07:12, a headset or the default output changing. The player opens the output device on the first play and keeps it, and kept the dead one: every later play "started in 0 ms", nothing pulled the audio, so the playhead never moved. It now opens the device again when the device reports an error, when Windows' default output is not the one it opened (checked on each play, so switching to a headset is followed), or when the playhead stands still for 0.8 s while playing; it goes on from where it stopped. If the reopened device stalls too, playback stops and the bar says Paused rather than pretending. Not reproduced by unplugging a device here; the reopen path was compiled and the app ran with it.
- **Importing a recording:** Home has "Import a recording" under the header, and a file dropped anywhere on Home is imported too (mp3, m4a/AAC, mp4, wav, flac, ogg; not opus or webm). The core decodes it (`symphonia`), mixes it to mono, resamples it to 16 kHz, writes it as the meeting's audio files, rebuilds the waveform and transcribes it with the live model in one pass (`src-tauri/src/session/import.rs`). The meeting is named after the file and shows a progress bar (reading, then transcribing, with time left) under its row and on the right. When the transcript is in, the written summary starts by itself. Playback, search, downloads and "Write it again" then work as on a recorded meeting. A file that cannot be read is removed again, with the reason under the Import button. An import is refused while a meeting is being recorded.
- **Speed:** 3 minutes of the KPI call, re-encoded to 48 kHz stereo to go through the resampler and the downmix, imported in 27 s in a debug build with Parakeet: 43 lines, reading right. An hour of audio would be about nine minutes at that rate, less in a release build.
- **Not done:** the clean-up pass with the second speech model does not run on an imported meeting; the meeting's date is the day of the import, not the day of the recording; no mp3 or m4a file was tried (there is none on this PC and no encoder to make one), only WAV; a meeting cannot be opened safely while it is still importing (opening it is not blocked).

## Asking an assistant about a meeting: the MCP server (2026-11-27)

Matt asked for a place to take a meeting and ask AI about it ("for kang meeting, prepare the things i need to say to kang and what the kpi should be"), to create tasks from there, and to run it on an AI subscription he already pays for, by OAuth or, he thought maybe better, through an MCP.

- **Why MCP and not a sign-in inside Scribe:** Anthropic allows its subscription sign-in only in its own apps; another app has to use a paid API key, and Matt has none and does not want one. An MCP server turns it round: Claude Desktop (or Claude Code, Codex, Cursor) is the chat, on the subscription, and Scribe is where it reads meetings and puts tasks. Nothing new to pay for, no chat screen to build.
- **What was built:** a second program, `scribe-mcp.exe` (`src-tauri/src/bin/scribe-mcp.rs`, the server itself in `src-tauri/src/mcp.rs`), which the assistant starts and talks to over stdin and stdout. It opens the same database as the app and works with the app open or closed. Seven tools: `list_meetings`, `get_meeting` (summary, decisions, tasks), `get_transcript` (paragraphs by speaker with times; a long one comes in parts of about 80,000 characters), `search_transcripts`, `list_tasks`, `add_task`, `complete_task`. The protocol is written by hand (five methods of JSON-RPC), with no MCP library.
- **Tasks are Scribe's actions:** `add_task` adds an action card to the meeting, under a "Follow-up" topic in its Unplanned column, so it shows on Home under what is owed, on the meeting's board, on the end screen and in the next meeting's "last time", with nothing new in the UI. A meeting with no map (an imported recording) first gets the headers a new map starts with. Home reads what is owed again when its window is come back to, so a task added in Claude is there on return.
- **The switch:** Settings has an Assistant tab. Until "Let my assistant read my meetings and add tasks" is on, every tool answers with a refusal that tells the assistant where the switch is; this is rule 4's cloud switch, because what the assistant reads goes to its company. With it on, the tab offers "Add Scribe to Claude" (one entry written into Claude Desktop's `claude_desktop_config.json`, in the Store package's folder and in `%APPDATA%\Claude`, whichever exist; the rest of the file is kept, and a file that is not valid JSON is left alone), the command for Claude Code, and the program's path for other assistants.
- **Checked:** a scripted MCP client (Node, over the real stdin and stdout of the built `scribe-mcp.exe`) ran against a copy of this PC's database: handshake, the seven tools listed, a refusal with the switch off, 8 meetings listed in 8 ms, a 30-minute transcript read as 317 paragraphs in 15 ms, a search, two tasks added, one ticked, and the rows in SQLite as the app expects them. The Settings tab was looked at under `vite dev`.
- **Not checked:** Claude Desktop itself has not been pointed at it. "Add Scribe to Claude" was not pressed on this PC, since it changes Claude's settings and that is Matt's to do. ChatGPT's app cannot start a local program, so it cannot use this; that would need the server reachable over HTTPS, which was not built.

## "Your name": the microphone on a call is a person (2026-12-21)

First on the "next" list of the section below; Matt said to add it. Settings, Audio has a "Your name" field. Empty, nothing changes.

**Why.** On a copy of the real database, all four long meetings were calls (system audio recorded) and three of them listed nobody, so every line was `Room` or `System audio` and nobody could own anything: the note-taker's owner list was empty, and the second reading and the summary could only use a name that was said aloud. The old rule for a call also took the first person on the list to be the one at this PC, which is wrong whenever the host lists only who they are meeting.

**Built.**

- `prefs.myName`, a text field under "Also record what this PC plays". Kept in this PC's settings; it goes where the transcript goes.
- `speakerNames(participants, loopback, me)`: on a call the microphone is that name, spelled as the meeting's list spells it when it is there (the owner match, Jaro-Winkler 0.8); one other person on the list is the system audio. A room is left as `Room`. The transcript on screen and in the database is not touched; the saved transcript file and what the models read carry the name.
- `Meeting.host` in the store, set only for a call with a name given. `ownersOf` (list plus host) feeds the note-taker's owner enum, the owner match on apply and the owner pickers. `listedOf` is the same when somebody is listed and empty when nobody is: the summary and the second reading take names from the talk in that case, and a list of one would have stopped anyone else owning anything.
- `givenToHost`: the host is given an action only where the cited line gives it to them (below).
- `pnpm notes … --loopback --me <name>` replays a transcript with it.

**What two real calls gave** (16 and 19 minutes, nobody listed, note-taker on the 4B then the reading on the 9B; counts and my reading of each owner against the lines it cites, nothing of the meetings is in the repo).

| | Actions | Given to the host | Rightly | Someone else's | Nobody took it on | Other owners |
| --- | --- | --- | --- | --- | --- | --- |
| Before the setting (2026-12-19, 16 min only) | 7 | 0 | — | — | — | 1, right |
| Name set, no check: 16 min | 6 | 5 | 2 | 2 | 1 | 0 |
| Name set, no check: 19 min | 7 | 5 | 3 | 0 | 2 | 0 |
| Name set, with the check: 16 min | 5 | 2 | 2 | 0 | 0 | 1, right |
| Name set, with the check: 19 min | 7 | 3 | 3 | 0 | 0 | 0 |

Told who the microphone is, both models hand that person what they only talk about: a task they put to the other side, something a third person "needs to" do, a "we need" nobody picks up, a remark with no task in it. Half of the ten were wrong. The check is not a prompt change (the 4B's filing breaks on those): it reads the cited line. The host's own line has to take the task on in so many words; someone else's line has to say "you" (not "you know") or the host's name. All five right ones passed it and all five wrong ones failed it. Ten actions on two calls is a small sample, and the wording list is English.

The written summary was run once with the name set (16 minutes, 9B): 2 action items, both with the right owner, one of them the host. It has no check of its own, because its action items are not tied to a line.

**Known gaps.**

- A card the check takes the owner from keeps its text, and the task may still be a non-task; the reading's own error rate (section below) is unchanged.
- The check knows "I'll", "I will", "I can", "let me" and a few more. "Sure, will do" after a request passes only because the request says "you"; a bare "on it" two lines later does not.
- A call taken by several people around one PC: everything the microphone hears is the one name.
- ~~The MCP server still gives an assistant the transcript with `Room` and `System audio`.~~ Done 2026-12-23: `get_transcript` and `search_transcripts` name the speakers by the same rule, written again in Rust (`src-tauri/src/speakers.rs`), and a transcript starts with a line saying who the names are. The name is read from the app’s settings file, which is in the roaming folder (`%APPDATA%\co.custore.scribe\settings.json`) while the database is in the local one. Checked over the real stdin and stdout of the built `scribe-mcp.exe` against a copy of this PC’s database (9 meetings): with a name, the three calls that list nobody read as the name and `System audio`, and the call that lists two people as those two, in the list’s spelling; without a name they read as before. Not checked from Claude Desktop itself. The rule now lives in two languages and nothing but the shared test cases keeps them the same.
- The 31-minute meeting (two people listed) and the three-hour one were not re-run with the name set.

**Not verified.** Nothing ran inside the Tauri window. The Settings field was looked at in the screenshot (`settings-audio`), typed into only in vitest.

## Decisions and owners: the second reading (2026-12-19)

The third of the board proposals of 2026-12-16; Matt chose it after the open list. Built, tested on his four real meetings, and shipped **switched off**, because on those meetings the model that can follow a meeting is right about half the time. The same afternoon Matt said to move it after Stop, where the larger model has the time; that is how it stands now, and the live reader is gone.

**Why the boards had no decisions.** Counted on a copy of the real database (counts only, nothing of the meetings is in the repo): the four meetings of ten minutes or more held 2, 0, 0 and 0 decision cards and 1, 2, 1 and 3 actions, against 44 to 82 notes each. The last three were started with Start now, so nobody was listed, every line is "Room" or "System audio", and the note-taker had no name it was allowed to give an action to. The one meeting that has a written summary has 7 decisions and 4 actions in the summary and 0 and 1 on its board.

**Built.**

- `src/engine/outcomes.ts`: `readMeeting` goes through a finished meeting about 400 words at a time and asks the model on this PC one question about each stretch (ARCHITECTURE 3.2). What comes back is checked against the transcript and added as decision and action cards beside the notes of those lines; an action the note-taker wrote with nobody named gets its owner. Nothing is rewritten or removed.
- **After Stop**, when "Look for decisions and who owes what" is ticked in Settings, Audio (off by default): once the transcript clean-up is done and the last notes are written. The end screen says how far it is and the written summary waits for it, so what it finds leads the summary's lists. Rebuild notes ends with it too.
- **Find decisions** (status strip, review only): the same reading on request, for any finished meeting, whatever the setting. It only adds, so it does not ask first.
- **Which model:** the 9B the written summary uses; if it is not pulled, the 4B for the rest of that meeting. A stretch neither answers ends the reading.
- `pnpm notes <transcript.jsonl> --outcomes [--trace] [--model <id>]` runs it over a recorded transcript with no map; `--live` replays the note-taker and then reads the meeting, as the app does after Stop.

**What the real meetings gave on the 4B** (the model that can follow a meeting; final prompt, 40 readings, 1 to 8 s each, 46 to 77 s a meeting in all):

| Meeting | People listed | Decisions | Actions | With an owner |
| --- | --- | --- | --- | --- |
| 31 min | 2 | 2 | 1 | 1 |
| 16 min | 0 | 0 | 6 | 2, both the wrong person |
| 19 min | 0 | 1 | 5 | 0 |
| 186 min | 0 | 2 | 5 | 0 |

Read against the transcripts by Claude, not by Matt: about 3 of the 5 decisions are decisions (one has the wrong figure, one is doubtful) and about 10 of the 17 actions are things someone took on. It misses decisions a person reading would see: the 19-minute meeting has at least four.

**And on the 9B, which is what runs now** (same prompt, 40 readings; about 10 s a reading with the PC idle, 20 to 35 s with other work going on, so 2.5 to 5 minutes a meeting):

| Meeting | People listed | Decisions | Actions | With an owner |
| --- | --- | --- | --- | --- |
| 31 min | 2 | 2 | 2 | 2 |
| 16 min | 0 | 0 | 6 | 1, the right person |
| 19 min | 0 | 2 | 8 | 1 |
| 186 min | 0 | 1 | 2 | 0 |

Read the same way: about 4 of the 5 decisions are decisions and none has a wrong figure; most of the 18 actions are things someone took on, two or three are garbled. So the larger model is wrong less often. It does not find more: it still misses most of what a person would call decided, and the 186-minute meeting gave 3 cards.

**What was tried** (five rounds; rule: a fix that fails twice is written down).

1. Asking for "decisions" and "actions" as two lists: 7 decisions on the 19-minute meeting, about 2 real. The rest were a figure copied from one line, a garbled line passed on, an open question.
2. Having the model label every point as decision, action, idea, question or fact, with the words quoted from the line, and keeping only the first two whose quote is in the transcript: the false decisions fell away. This is what shipped.
3. Asked for the list alone, the model closed it empty on about one stretch in three. Two sentences on what the stretch was about, written first, stopped that.
4. **The wording decides the result.** With the phrases people use to settle a thing copied into the prompt from one of the meetings, that meeting gave 3 decisions, all real. Those phrases came from the test data, so they were replaced with invented ones, and the same meeting gave 1. The 4B finds a decision when it sees a phrase it was shown, and not otherwise.
5. The 9B, same prompt: the table above. Too slow to follow a meeting, fine after one.

**Owners.** With people listed, the owner is one of them (1 of 1 on the meeting that had a list). With nobody listed it can only be a name that was said: someone who says "I'll do it" is "Room", and gets no owner. A third person who is merely mentioned was made the owner twice. A "can" heard as a name was made the owner twice until names heard only after "okay" or "yeah" were refused.

**Not verified.** Nothing here has run inside the Tauri window or after a real Stop; it ran in vitest, in the replay script against Ollama, and in the screenshots (`review`, `settings-audio`). One real meeting (16 minutes) was replayed end to end with the script, the note-taker and then the reading on the 9B: 8 readings, none failed, 1 decision and 5 actions added to a board that had 2 actions and no decision, and 1 owner filled in. The end screen's line while the reading runs was not looked at: no fixture shows it.

**Next, in the order I would do them.** (1) A "your name" setting, so the microphone on a call is a person and "I'll do it" has an owner even when nobody is listed. (2) Show what the reading found as suggestions to accept, not as cards. (3) Recall: the reading and the written summary ask the same model about the same stretches in two different ways; one question that serves both would halve the wait and could be tuned once.

## What is still open (2026-12-19)

The first of the three board proposals of 2026-12-16; Matt said to start on it.

**Built.**

- **Marking:** Q or B on the live screen writes a new card as an open question or a blocker under the topic the talk is on. The button in a card's corner ("Flag as open", then "Settled") does it for a card that is already there, and the card editor has the choice and a Settled tick. Every one is undone by Ctrl+Z.
- **On the card:** a small tag, "Open question" or "Blocker"; "…, settled" in grey once it is.
- **Open, in the rail:** between Pins and Research. Blockers first, then questions in the order they came up, then research that is still out or not yet read. Clicking a row shows its topic on the map (or opens the research answer); each card row has "research this" and "settled".
- **Summary:** a "Still open" section in all three presets, with the time each came up.
- **Kept:** two columns on `cards` (migration 4), so a meeting opened again has its open items.
- **Screen:** `live-open`.

**Not verified.**

- Nothing here has run inside the Tauri window; it ran in vitest, in Playwright against `vite dev` and in the screenshots. Migration 4 ran in `cargo test` on a fresh database, not on Matt's real one.
- The "Still open" section was checked in tests, not looked at on the end screen: the end fixture has nothing open.

**Not built.** The note-taker never marks anything open. Open items are not on Home, not in the MCP server's `get_meeting`, and not carried into the next meeting the way open actions are ("From last time"). With the answer to a research question open, the rail at 1280×800 shows one and a half Open rows before it scrolls.

## Research in the middle of a meeting, and what the boards look like (2026-12-16)

Matt asked where the project stands, for work on how the board keeps track of a meeting, and for research he can set off mid-meeting and come back to.

**Built: research, typed.**

- **Asking:** the box under RESEARCH in the rail, Ctrl+K ("research …" or "check …" puts the web row first; otherwise it is the last row), or the magnifier that shows when the mouse is over a card. The card goes on the map at once, under the topic the talk is on; the meeting is not interrupted.
- **Answer:** in the rail's Research section, newest first, with a "new" mark until it is opened: the answer, the numbered pages it came from (they open in the browser), Show on map, Ask again, Remove. The card on the map shows "looking it up…", "answer ready" and the same mark; clicking it opens the answer in the rail.
- **Settings → Research:** what leaves the PC, where to make the key, Save, Try a search, Remove.
- **Kept:** in `jobs`, so a meeting opened again still has its research.
- **Screens:** `live-research`, `settings-research`.

**Not verified.**

- No search has been made against Ollama's service: there is no key on this PC, and making one is Matt's to do. `research.rs` is tested against replies shaped as Ollama's documentation shows them, not against the real thing. Whether a free account's allowance is enough is unknown.
- The 4B model's answers from real extracts have not been read by anyone. The prompt has only run in tests with a fake model.
- None of this has run inside the Tauri window; it ran in vitest and under `vite dev` with made-up pages.
- `pnpm screenshot` exits 1 on `end.light` and `end.dark` ("the summary could not be written"): the end fixture's fake core has no model and `src/lib/jobs.ts` logs that as an error. This was so before this work (31e340d); every image is still written.

**Not built.** Asking by voice. Research on the end screen, in the written summary, in the download and through the MCP server. A suggestion from the note-taker that something should be checked.

**What the real boards show** (counts only, nine meetings in Matt's database):

- **Too many topics when there is no agenda.** A 16-minute meeting: 13 topics for 46 cards, one topic with 21 and seven with one or two. A 19-minute meeting: 16 topics. A three-hour meeting: 20 topics, eight of them with one card.
- **No decisions.** The last three meetings have 44, 45 and 71 notes and not one decision card.
- **Actions without owners.** One to three actions a meeting; in two of the last three, none had an owner.
- **Nothing says what is open.** A question nobody answered and a thing that is blocking are plain notes; nothing shows where the meeting is now or what was left hanging.

Proposals, none built: see the report to Matt of this date. The 4B's filing is fragile to prompt wording (above, "After the first real call"), so each of these needs the golden test and the real recordings before it ships.

## After M2 — the screens around a meeting (2026-11-19)

Matt asked to keep building before his real 60-minute meeting (planned for 2026-11-20), on parts that do not lean on capture. The M2 gate is still open; see "The gate test, for Matt" below. Nothing in capture, echo handling, the cutter or speech-to-text was touched. The one change in the Rust core is two commands that read and save a meeting's summary. Proposals for what to build next, for Matt to pick from, are in `docs/PROPOSALS.md`.

### What was built, and how it was checked
- **Edit a card on the map** (PRD F4.6). The pencil on a card, or Enter with the card focused, opens it in its own row: text, kind, and for an action the owner and due date; Delete is there too, with the Undo toast. The topic menu has **Add card**. Each save is one operation, so `Ctrl+Z` takes it back.
- **Home** (UI_SPEC §3.1). A search box over titles, agenda, people and every transcript; a meeting that matched on what was said shows the lines, and a line opens the meeting playing from that moment. A click on a meeting now selects it and shows its decisions, actions and pins on the right; **Open** or a double-click goes in.
- **End screen** (UI_SPEC §3.3, M5 task 1 without sending). **Stop now goes here.** Decisions, actions, pinned topics and quotes, each with a tick; text, owner and due date are edited in place; an action with no owner is pointed out. The summary is written from the ticked rows as they change, in three layouts, with no model. A layout the host types is written by `qwen3.5:4b` on this PC. One draft per owner, with Copy. The summary is saved with the meeting. **Map and recording** goes to the review screen, and a past meeting has a **Summary** button.
- **`Ctrl+K`** (UI_SPEC §4.6): finds topics, cards and transcript lines of the open meeting. Enter on a topic or card puts that topic at the top left of the map; a line plays.
- **A banner when the map is not being written**: if the local model does not answer, the live screen says so. Before this the map just stayed empty.
- **Checked in the real app** (`pnpm tauri dev`, the synthetic meeting as the microphone, driven through the debugging port): a 1.5-minute meeting; a card edited and one added by hand; `Ctrl+K`; Stop → end screen with the summary already written; an owner changed there; the one-pager layout; Map and recording → a click on the waveform had the playhead up in 103 ms → Summary; Finish; Home's preview and search; the meeting reopened with its summary, layout and ticks as left.
- **Tests**: 326 TypeScript, 70 Rust, 38 Playwright, all passing locally. `pnpm screenshot` now covers 18 states, light and dark.

### Proposals A and B, built the same day at Matt's word ("Yes, build A and B")
- **An action can be done.** The card editor has a **Done** tick for actions; a done action is struck through on the map. The core keeps when (`cards.done_at_ms`, migration 2).
- **Home → Open actions.** A tab on the right of Home lists every action not yet done, across meetings, by person, oldest first, with the meeting it came from and a time that opens it there. A tick marks one done; it stays in view, struck through, until Home is opened again. A meeting that was wrapped up counts only the actions left ticked on its end screen; one that never was counts all of them.
- **From last time.** A meeting being held shows, at the top of the right rail, the actions still open from earlier meetings with the same title (case and spaces ignored). Tick what is done; the rest will be there next time. It folds away, and is absent when nothing is owed.
- **New meeting like this**, on a meeting in Home: the Pre-meeting sheet opens with that title, agenda and people, and offers what that meeting parked as agenda headers, one click each.
- **Start now**, on Home: one click, no sheet; a meeting titled with the date and time, no agenda, recording.
- **Checked in the real app** on the database from the earlier runs, which was upgraded in place: Home showed 4 open actions from the three earlier test meetings, by person; **New meeting like this** on one of them opened the sheet filled in; the new meeting showed that meeting's one open action under From last time; ticking it there left 3 on Home after Finish; **Start now** was recording one click later, titled with the time.
- **Left out of A on purpose:** the pinned topics of the last meeting are offered in the Pre-meeting sheet, not in the live rail, because that is where the agenda is edited. "Still open" needs no button: not ticking is the answer.
- **Not built:** nothing marks an action as late (due dates are text), and an action cannot be handed to someone else from Home (open the meeting and edit the card).

### Proposals C to F, built the same day at Matt's word ("Yes, build them")
- **Read back** (C), on the end screen: the ticked actions one person at a time, in the order people were first given something, with what nobody owns last. Right arrow or Enter goes on, left arrow back, Escape closes. Under each action are the other names; one click hands it over, and the page stays on the person being read.
- **`M`, and a Mark button on the timeline** (D): keeps the last 20 seconds at once as a highlight and a quote card on the topic on the table, with no naming step. The card quotes the end of what was said, not the start. `Ctrl+Z` takes the card back.
- **`N`, `A`, `D`** (E): open the new-card editor on the topic on the table as a note, an action or a decision. With no topic yet, a "Notes" topic is made under the first header. The map moves to the topic only if it is out of sight. Typing `@kabs` in a card gives it to Kabs and makes a note an action; an `@` that matches nobody in the meeting is left as typed.
- **The owner chip on the map is a control** (F): a click lists the people in the meeting, a second click gives the action to one; "No owner" and "Someone else…" are at the bottom. An action nobody owns shows a dashed `?` in the same place.
- **Checked in the real app:** in a six-minute test meeting, `A` and `D` followed at once by typing wrote the whole line (the first run lost the first three letters, which is why keys are now held until the box has the focus) and `@kabs` set the owner; the box opened in view at the end of a 13-card topic; a click on a dashed `?` chip listed the four people and gave the action to one without playing the card; `M` kept 00:05:42–00:06:02 with a quote card; Read back showed three people's actions and moved with the arrow keys.
- **Limits:** the read-back uses the app's largest type (18 px for the name, 15 px for the actions), because UI_SPEC §1 allows nothing larger; it was written to be read from the host's own screen, not from across a room. A highlight kept with `M` has no name on the waveform. `N`, `A`, `D` and `M` do nothing while the cursor is in a text box, like the map's other keys.

### Proposal G, built the same day at Matt's word ("Yes, build G")
- **Rename.** The "⋯" beside Open on a meeting in Home has **Rename**: the title becomes a box; Enter or clicking away saves, Escape leaves it. An emptied title is not saved.
- **Delete.** The same menu has **Delete…**. It first says which meeting, how much was recorded, that the recording, transcript, notes and summary go, how many open actions go with it, and that it cannot be undone. **Keep it** has the focus, and Escape is "no". The core removes the meeting's folder first and then its rows (people, transcript and its search index, map, highlights, summary), and refuses a meeting that is being recorded.
- **Checked in the real app:** on this PC's own data, the one-click test meeting was renamed in place, and the newest test meeting (six minutes, 10 open actions) was deleted after its confirmation: it left the list, Open actions went from 13 to 3, and its folder was gone from `%LOCALAPPDATA%\co.custore.scribe\meetings` while the other five folders and the `models` folder were untouched. Refusing a meeting that is being recorded is in the core and was not exercised: Home cannot be reached while one runs.
- **Limits:** deleting is for good; there is no bin. A renamed meeting no longer matches the earlier meetings of its old title, so "From last time" follows the new name. The speech models and the other meetings are never touched: the core checks that the id is a plain id before it is made into a path.

### The four small leftovers, built the same day at Matt's word ("Build leftovers")
- **Save the summary as a file.** **Save as…** beside Copy on the end screen opens Windows' own Save dialog, offering `<title>, <date>.md`, and writes what is on screen there. The screen then says where the file went. Closing the dialog changes nothing; a folder that cannot be written says so. The dialog is opened by the core (`save_text_as`), so the page is still granted neither the dialog nor the disk; the file name is cleaned of anything that could name a folder before it is offered.
- **"+" after the agenda chips.** It becomes a box; Enter or clicking away adds a header at the end of the agenda, before Unplanned, and the map goes to the new column. Escape or an empty box adds nothing. A title the agenda already has shows that column instead of making a second one. It is one undoable step (Ctrl+Z).
- **Remove a highlight.** A click on a highlight still plays it, and now also puts it "in hand": the line above the wave shows its times, its name and **Remove highlight**. Without a mouse, the highlight the playhead stands in (`[` and `]` move it) is the one in hand. After removing, the line offers **Put it back** for five seconds. The quote card the highlight made stays on the map; it is deleted like any card.
- **Theme.** Settings has a third tab, **Appearance**: Same as Windows, Light, Dark. It changes at once and is remembered.
- **Not checked in the real app when this was committed.** The four were seen in Chromium against the fixtures (screenshots and Playwright). The Save dialog is Windows' own and has been compiled, not opened; that is the one to try first.
- **Tests**: 334 TypeScript, 71 Rust, 40 Playwright, all passing locally. `pnpm screenshot` covers 19 states (`settings-appearance` is new).

### The cards on the live board, restyled (2026-11-20)
Matt, after the due dates on Home: "this is not during meeting and the cards that come up", and "can we improve the uiux and the design because right now it sucks". What he listed beside that (new topics opening side by side, a colour for pinned and off-agenda, the zoom that emptied every topic, the note-taker and its models) was already built by the other session in `2741fe3` and `4bd6a2b`; this is the look of the board itself.
- **What was wrong.** Every card was the same grey row: a 3 px bar, a line of text, and a line of mono time under each one. Sixty cards were sixty identical rows and a hundred and twenty lines; what was decided and what was owed did not stand out from what was merely said.
- **Decisions and actions are filled blocks; notes are plain text.** A decision is a blue block in semibold. An action is a warm block with its owner chip, and under it who and by when. A note has no fill and no second line. A quote and a research card keep their own tints.
- **The time is on the card's corner when it is pointed at or focused**, with the pencil, not on every row. A click on a card still plays it from there.
- **A due date on a card is read as a date**, as on Home: `Kabs · due tomorrow (Wed, Nov 18)`, and `1 day late` when a finished meeting is read after the date. The day counted from is the day the meeting started (`LiveMeeting` asks the core for it).
- **The board has a whiteboard's dots**, and Tidy, Fit and zoom sit on a solid strip so cards no longer show through them.
- **The `silent | speaking` control is gone from the status strip** until the scribe exists (M3): it did nothing.
- **Not changed:** the layout, widths and zoom (the other session's board work stands), the rail, the transcript, the timeline, Home, the end screen. The same look has not been carried to the end screen's lists.
- **Checked:** `live`, `live-ghost`, `live-unplanned` and `review` in Chromium, light and dark. Not run in the real app. No Rust touched; the Rust half of check and test was not rerun.
- **Tests**: 393 TypeScript, 40 Playwright, all passing locally.

### A due date read as a date (2026-11-20, Matt: "yes start on the due date, hold H")
- **What it does.** A due text is still kept exactly as it was said. Beside it the app now shows the day it meant, counted from the day of the meeting: `due Friday (Fri 20 Nov)`. On the day itself it says `(today)`. Past it, an action that is not done says `2 days late`.
- **Where.** Home → Open actions (each person's actions are now in the order they fall due, undated ones last, and the person's line says how many are late); the selected meeting's preview on Home; and "From last time" in the live rail.
- **Where not, yet.** The end screen, the summary and the drafts still show the text alone; those files were being changed by another session. Cards on the map got it the same day (see above).
- **What it reads.** today, tonight, EOD, tomorrow, the day after tomorrow; a weekday, with "this" or "next"; this week, next week, early next week, end of the month, next month; "in 3 days", "two weeks", "in a month"; and dates said as dates (21 Nov, Nov 21st, 21/11, 21.11.2026, 2026-11-21, "the 21st"). A time of day or "by" in front is ignored. Anything else ("after CLA signs", "soon", "Q2") has no date: it is shown as it is and is never called late.
- **Limits.** English only. The day counted from is the day the meeting was created, which is the day it was held unless it was set up days ahead (the preview uses the day it started). Nothing is stored: the date is worked out each time, so a change to the rules changes old meetings too. Not run in the real app; no Rust was touched, and the Rust half of `pnpm check` and `pnpm test` was not rerun for this change.
- **Tests**: 392 TypeScript, 40 Playwright, all passing locally.

### Not verified
- **The model-written layout, beyond one try.** Asked for "one short paragraph in plain words, then the actions as a table" on a cut of the fixture's notes, the local model answered in 42 s with a correct table and a paragraph that got a condition wrong (it wrote that the quote is 42 *if* a Q2 batch is signed; the notes say 42, or 40 if it is signed) and added dollar signs. The screen says a model wrote the text and to read it against the lists. The three built-in layouts use no model and cannot do this.
- **Copy** in the installed app. `navigator.clipboard` was not exercised in the real window.
- **A long meeting on the end screen.** The lists were seen with 4 decisions and 11 actions; 40 actions were not tried.
- **CI** for these commits was not waited for.

### Built differently from the spec, for Matt to confirm
- **Stop lands on the end screen** as UI_SPEC §3.3 says, which replaces the earlier choice of staying on the map (listed under M2 below). The map and the recording are one button away.
- **Everything is ticked when the end screen first opens**, and the host unticks what is wrong. UI_SPEC says only that a tick means "in the summary". The alternative, nothing ticked, makes the host tick fifteen boxes after every meeting.
- **The three summary layouts are written without a model.** PRD F10.2 describes a generator that takes a layout instruction; the instruction box does that, with the local model. The presets being instant and unable to invent anything seemed worth more than their being model-written.
- **A click on a meeting in Home selects it; Open or a double-click goes in.** It used to open on one click. The preview needed a selection.
- **Drafts are copied, not sent**, and edits to a draft are kept only while the screen is open. Sending is M5.

### Left unfinished here
- The summary can be saved as a Markdown file; the other exports of PRD F10.5 (transcript as txt/srt, the map as JSON) are not built.
- A card added on the map after the first wrap-up starts ticked only if it was added by hand in review; anything else added later starts unticked.
- Pinned topics have **Schedule** on the end screen, which marks them; the `.ics` file is M5.
- Home's preview does not show the written summary, only the lists it was made from.
- Still missing from the M2 list: the level test in Settings, changing microphone mid-meeting.
- A header added with "+" cannot be renamed, reordered or removed except by Ctrl+Z; an empty one stays as an empty column.
- `scripts/shot.ts` is a helper for one screenshot of a screen state after a few clicks; it needs `vite` on port 4173.

## M2 — Live capture and transcript (2026-11-19)

Built on the reference PC in the order of the approved plan below. Everything that could be checked without a person in a room has been; the gate itself (TEST_PLAN §4) needs Matt and is described under "The gate test, for Matt".

### What works, and how it was checked
- **Capture.** The vendored Anarlog crates open the microphone and the WASAPI loopback of this PC, resample to 16 kHz and cancel echo; `capture_probe` showed both delivering audio (31 frames a second, no gaps). Our cutter turns that into utterances: 700 ms of silence ends one, 30 s is the longest, and past 10 s the next 300 ms pause ends it.
- **Speech to text.** Parakeet-TDT 0.6B v3 (int8) through the official `sherpa-onnx` crate, on the CPU. The downloader was run against Hugging Face: a download cut to 300 MB resumed with a range request and passed its SHA-256.
- **The whole pipeline in the real app** (`pnpm tauri dev`, the synthetic meeting playing as the microphone, driven through WebView2's debugging port): New meeting → Pre-meeting sheet → Start recording; transcript lines appear and the local model (`qwen3.5:4b`, through the core's relay) puts cards on the map; hold-to-pause holds, one click resumes; Stop leaves the meeting in review; Home lists it.
- **Forced kill, in the real app.** A meeting was killed with `Stop-Process` 71 s in. On relaunch Home asked "Recover meeting “Bench kill”?"; Recover brought back 71.3 s of audio, the 17 transcript lines from before the kill plus one transcribed from the unheard tail, the 5 cards, and a timeline that plays. The same was done without the window (`soak.exe`): killed at 77 s, 75.1 s of audio and 18 segments recovered, 1 added.
- **Timeline.** In the real app a click on the waveform had the playhead on screen 14 to 61 ms later; the core logged playback starting in 0 to 31 ms. A dragged region asked for a name and became a quote card.
- **Screens.** `pnpm screenshot` writes 12 states in light and dark, among them `live`, `paused`, `nomic-error` and `model-missing`; reviewed against UI_SPEC §2.
- **Tests.** 248 TypeScript tests, 66 Rust tests, 25 Playwright tests. No test needs a sound device or a model. Windows CI is green on run 16 (`037e4de`). Runs 13 to 15 failed in `pnpm test` for a reason in the runner, not the code: its cache restored the folders of the sherpa-onnx download without the libraries in them, and the build script took the folder for a finished download. CI now removes both before building.

### Numbers (reference PC: Ryzen 5 2600, 16 GB, Windows 10; all on synthetic speech)
`scripts/make_test_audio.ps1` reads the golden fixture aloud with Windows' two built-in voices: 7.4 minutes, 46 lines. It is clean, evenly paced American English with no room, so these numbers are a floor for real meetings, not a prediction.

| What | Result |
| --- | --- |
| Parakeet, real-time factor (`scripts/bench_stt.ps1`, idle PC, 352 s of speech in 113 utterances) | 0.21 at 2 threads, 0.16 at 4, 0.16 at 6 |
| Parakeet, time to transcribe one utterance at 6 threads | median 0.42 s, 95th percentile 1.09 s, longest 1.64 s (an 11.8 s utterance) |
| Parakeet, model load and peak memory of the bench | 3.1 s (kept loaded between meetings); 1,016 MB |
| Silero VAD | 3.5 s for 444 s of audio |
| Whisper large-v3-turbo, real-time factor at 6 threads | 2.12: slower than speech. Median 5.9 s an utterance. Not usable live on this CPU |
| Segment on screen after the speech ends, real app, 2.7-minute meeting, one source | median 1.17 s, 95th percentile 2.11 s, worst 4.72 s (the first utterance, which waited for the model to load) |
| **60-minute soak** (`scripts/soak.ps1 -Minutes 60 -Loopback`: both sources fed speech without a break) | 3,600.4 s on the meeting clock, 1,832 segments, 15,332 words; the transcript never more than a few seconds behind the clock; 361 ten-second files per source, 220 MB of audio |
| Soak, memory of the process | 1,316 MB private at minute 5, 1,323 MB at minute 60: 7 MB of growth (working set 1,004–1,113 MB throughout) |
| Soak, segment after the speech ends | median 1.31 s, 95th percentile 2.68 s, worst 9.0 s. Two sources were being recognised at once for the whole hour, and for the first 25 minutes the PC was also compiling and running the test suites |
| Real microphone and loopback, 91 s (`soak.exe --devices`, test speech through the speakers) | 22 segments; median 1.16 s, 95th percentile 1.80 s, worst 1.85 s |
| Seek: click to playhead | 14–61 ms |
| Recovery of a 71 s meeting | under 5 s, most of it loading the model |

The latency is the cutter's 0.7 s of closing silence plus the recognition. The gate's "≤ 2 s" holds at the median in every run and is broken at the tail: a 10 s utterance takes 1.6 to 1.9 s to recognise on this CPU, so it lands at 2.3 to 2.6 s, and with two sources talking at once a line can wait for the other source's recognition to finish. The ways to shorten that are a lower cut-off than 10 s, or a GPU build of sherpa-onnx.

### Not verified
- **A real room.** Nothing here has heard a person. Accuracy on real voices, accents and Singlish, crosstalk, a noisy room, a far microphone: all unknown.
- **Echo from speakers is reduced, not gone.** Two 90-second runs with the test speech through this PC's speakers and its real microphone open; loopback was transcribed as `system` correctly both times. In the first run (before the guard) the canceller let the first 10 seconds through, two lines doubled as `laptop`, then held but for one fragment. An echo guard was then added (`audio/echo.rs`): it drops a microphone utterance whose loudness follows the system audio (correlation ≥ 0.70) or that is 40 dB or more under it, and only while system audio is playing. In the second run it dropped the start-up leak, and six garbled fragments still came through between 35 and 76 s ("Interesting blows.", "And I offer four things."): the canceller did worse in that run, and what it half-removes (19 to 34 dB under the system audio, correlation 0.25 to 0.56) cannot be told from a quiet person talking over the speakers, by loudness pattern or band by band. So TEST_PLAN §4.3's "no doubled text" is not met on speakers. With headphones there is nothing to cancel. `stats.json` counts what the guard dropped (`echoes_dropped`). Whether this matters in practice, and whether the larger AEC models Anarlog ships (256 and 512, 57 MB, not vendored) do better, is for a real call.
- **The no-microphone path on real hardware.** The error is covered by tests with a stand-in source; nobody has unplugged a real microphone, before or during a meeting.
- **A release build.** Everything ran as `pnpm tauri dev`. The installed app's origin differs, which is why the structurer's requests go through the core; that path was used in dev, not in a built app. **2026-11-23:** first `pnpm tauri build`, from `7fe49fc`, for Matt to try on a second PC: 5 min 27 s, `Scribe_0.1.0_x64-setup.exe` is 15.8 MiB, `scribe.exe` 34 MB and needs no DLL beside it (sherpa-onnx is linked in; no VC++ runtime import). The release app starts on the build PC and opens its window. The installer itself was not run, no meeting was held in the built app, and `webviewInstallMode` is still the default (downloads WebView2 if it is missing), not the embedded bootstrapper ARCHITECTURE §7 names. The installer is not signed, so Windows SmartScreen warns.
- **Whisper in a meeting.** It downloads, verifies, loads and transcribes in the bench. It was not run in the app, where it would fall behind.

### Built differently from the plan or the spec, for Matt to confirm
- **The map is saved through a typed command, not SQL from the webview**, and `tauri-plugin-sql` is gone in favour of `sqlx` used from Rust. The approved plan said the webview would write through the plugin; the plugin cannot make a multi-row commit all-or-nothing (DECISIONS 2026-11-19).
- **The structurer runs on the main thread and talks to Ollama through the core**, not from a Web Worker (DECISIONS 2026-11-19).
- **Ten vendored crates, not eleven**: with `audio-utils` trimmed, `audio-mime` is not needed.
- **Utterances are cut at 10 s, not 15 s**, at the next 300 ms pause.
- **Data lives in `%LOCALAPPDATA%\co.custore.scribe`**, not the roaming profile.
- **`Start recording` does not turn red on hover** (L5).
- **A `Stop` button in the status strip.** UI_SPEC has no Stop control. (When this was written Stop left the meeting on its map, in review; since the end screen was built Stop goes there. See "After M2" above.)

### Things M2 left unfinished
- No level test in Settings, no `+` to add an agenda header mid-meeting, no way to remove a highlight, no microphone change during a meeting (DECISIONS 2026-11-19).
- A model downloaded during a meeting is used from the next meeting on; the running one stays without a transcript.
- Recovery transcribes at most the last two minutes of unheard audio per source. A meeting recorded with no model stays untranscribed: there is no "transcribe this recording" yet.
- No diarization: every line from the microphone is `Room`, every line from loopback `System audio`.
- `confidence` is always 1.0.
- The local model repeats itself on short batches: in a 2.7-minute run it wrote the same decision ("quote 42 a set…") three times, each citing different segments, so the dedupe rule did not catch it. Windows' voices pause at every sentence, which makes many short utterances and small batches; a real meeting may behave differently. Worth a look with real transcripts before M3.
- **Relaunching within a few seconds of a forced kill can fail.** The killed window's WebView2 processes take a moment to exit, and an app started before they have gone exits at once (seen once: started 23 s after the kill, exit code −1). Started again, it ran. An installed app killed from Task Manager takes its WebView2 processes with it, so this may be a dev-only effect; not investigated.
- `ort` is built without `copy-dylibs`, so the app loads Windows' own `DirectML.dll`. Fine on Windows 10 and 11; the installer (M5) should decide whether to ship a newer one.
- The vendored crates' own tests are not run: they need Anarlog's test data.

### The gate test, for Matt (TEST_PLAN §4)
Expect some doubled or garbled `Room` lines while the podcast plays through speakers (see "Echo from speakers" above); note how many and when. A second pass with headphones shows the difference.

Needs a microphone, speakers, and about 75 minutes. From `C:\dev\scribe`:
1. `pnpm tauri dev`. On Home, the gear → **Audio**: pick the microphone, tick **Also record what this PC plays**. **Speech**: Parakeet should read "Installed".
2. **New meeting**: title `Bench 60`, agenda `A`, `B`, `C`. **Start recording**.
3. Speak for 2 minutes. Play a 20-minute podcast through the speakers; talk over it twice. Check: the podcast's lines read `System audio`, yours `Room`, and nothing appears twice. With a stopwatch, time 10 of your own lines from the end of the sentence to the text appearing; the median should be 2 s or less.
4. Task Manager at 0, 30 and 60 minutes: `scribe.exe` should grow by less than 300 MB.
   (When you press **Stop** the app now goes to the end screen. **Map and recording**, top left, takes you to the map, transcript and timeline for step 6.)
5. At 45 minutes, end `scribe.exe` in Task Manager. Wait ten seconds, `pnpm tauri dev` again. Home should ask to recover `Bench 60`; **Recover** should show the transcript and a timeline that plays up to the kill. (Killing at 45 minutes ends that recording; for the 60-minute memory reading, run a second meeting or skip the kill on the first.)
6. Timeline: click 5 transcript lines and 5 places on the waveform (the sound should start at once); drag across the waveform, name it, and see a quote card on the map.
7. The numbers the app measured are in `%LOCALAPPDATA%\co.custore.scribe\meetings\<id>\stats.json` after Stop (not after a kill).

### For the next session
- `powershell -File scripts/soak.ps1 -Minutes 60 -Loopback` repeats the long run without a room; `-KillAtMinute 45` adds the kill and recovery; `-Devices` uses the real microphone.
- The app's database and recordings from this session's test meetings are in `%LOCALAPPDATA%\co.custore.scribe` (`Bench 5`, `Bench kill`, `Smoke end screen`). Delete the folder's `meetings` directory and `scribe.db*` for a clean start; keep `models`.
- The app's own window can be driven by a script: start `pnpm tauri dev` with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` and connect Playwright with `chromium.connectOverCDP('http://127.0.0.1:9222')`. That is how the real-app checks above were made; with `SCRIBE_TEST_AUDIO` set as well, no microphone is needed.
- With Chrome and Ollama open the PC has under 2 GB free, and a full Rust build can run out of memory (rustc exits with code 1 and no message). `CARGO_BUILD_JOBS=4` gets through.
- `cargo test` rebuilds the example tools, so it fails while `soak.exe` is running; `cargo test --lib` does not.
- CI's job log needs admin rights to read. The workflow now repeats the failing lines as annotations, which anyone can read through the checks API.
- Speech-model hotwords (participants' and customers' names) would help: the bench heard "Kabs" as "Cabs" and "UDO" as "Udo" and "Uto". sherpa-onnx supports hotwords for transducers; not tried.

## M2 — plan (approved by Matt, 2026-11-19)

Approved as recommended: the nine questions below are answered yes (1–6, 9), both model downloads are approved (7), and test speech may be played through the PC's speakers a few minutes at a time (8). Seven steps in BUILD_PLAN order, one or more commits per step, `pnpm check && pnpm test` before each commit, a push after each step.

### What I checked before planning
- **Anarlog** (`fastrepl/anarlog`, MIT outside `enterprise/`): head of `main` is `9c1cbe287019e7ca199ee77bd5f6d095cf076ad8` (2026-11-17). `audio-actual`, `aec` and `vad` exist, but they do not stand alone. `audio-actual` needs `audio`, `audio-device`, `audio-interface`, `audio-sync`, `audio-utils`, `resampler` and `aec`; `aec` and `vad` need `onnx`; `audio-utils` needs `audio-mime`. That is 11 crates, not 3. None is under `enterprise/`. (Built: 10. With `audio-utils` trimmed, `audio-mime` is not needed.)
- `audio-actual` already does mic + WASAPI loopback → resample → echo cancellation in one stream (`AudioInput::from_mic_and_speaker`). `vad` is Silero v6.2 and returns a speech probability per 32 ms; cutting utterances from that is ours to write.
- `aec` and `vad` run their models through `ort` (`=2.0.0-rc.10`, MIT OR Apache-2.0), which downloads ONNX Runtime when it builds. sherpa-onnx carries its own ONNX Runtime. Two copies in one program may clash at link time.
- `audio-utils` pulls in `vorbis_rs` (a C build) and `rodio` with `symphonia-all`. Symphonia is **MPL-2.0**, which the stack line ("all MIT/Apache/BSD") does not cover. `audio-actual` uses three small functions from `audio-utils`.
- **`sherpa-rs` is deprecated.** Its repository was archived on 2026-03-08 and its README says to use the official bindings. The last release, 0.6.8 (2025-10-05), is pinned to sherpa-onnx v1.12.15. The official crate is `sherpa-onnx` 2.0.1 (Apache-2.0, 2026-10-27, from k2-fsa), with examples for Parakeet, Whisper, Silero VAD, keyword spotting and Kokoro.
- **Models** (Hugging Face, files fetched one by one, so no archive to unpack): Parakeet-TDT 0.6B v3 int8, `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` at revision `ed5d745`, 670 MB in four files, CC-BY-4.0, SHA-256 published for the three model files. Whisper turbo int8, `csukuangfj/sherpa-onnx-whisper-turbo` at `2ca6ff6`, 1,037 MB in three files, SHA-256 published.
- **This PC**: one microphone endpoint and two outputs (headphones, the monitor's speakers) are present; whether the microphone hears the room is not known. C: has 92 GB free. The RTX 3070 already has 3.7 of 8 GB in use by Ollama. `cmake`, `clang`, `ffmpeg` and `gh` are not installed; nothing below needs them. Two Windows speech voices are installed (David, Zira).

### Step 1 — Vendor the capture crates; mic + loopback → utterances
1. A half-day spike first, before any capture code of ours: copy the 11 crates into `crates/vendor/anarlog/` at the commit above with the MIT `LICENSE`, build them, and run one small program that opens the microphone and the loopback and prints levels. The same spike links `ort` and sherpa-onnx into one binary to see whether the two ONNX Runtimes coexist. If the crates do not build or capture misbehaves within the half day, switch to Meetily's cpal/WASAPI path and write down why (`prompts/milestones.md`).
2. What is changed in the vendored copy, and nothing else: each `workspace = true` dependency becomes the version Anarlog's root `Cargo.toml` pins; tests, benches and example data that need Anarlog's test crates are left out; of the AEC models only the 128 pair (7 MB) is copied, not the 256 and 512 pairs (57 MB); `audio-utils` is cut to the three functions `audio-actual` uses, which keeps Symphonia and the Vorbis C build out. Each change is listed in `crates/vendor/anarlog/VENDORED.md`. Capture, AEC and VAD code is not rewritten.
3. Ours, in `src-tauri/src/audio/`: `capture.rs` (devices, start and stop, a `Source` trait with the real capture and a file source that plays a WAV at real time for tests), `vad.rs` (utterance cutter: 700 ms of silence ends an utterance, 30 s is the longest; over 15 s it cuts at the next 300 ms pause so a long speech does not wait), `levels.rs` (`audio:levels` at 20 Hz).
4. Tests: the cutter on a synthetic 40 s signal with gaps, with a stand-in for the Silero model; the 30 s limit; levels batching. No test needs a sound device, so CI can run them.
5. Vendored crates are path dependencies outside lint and format checks (`.prettierignore`, clippy runs on our package only).

### Step 2 — Speech to text and the model downloader
1. `stt/mod.rs`: `trait Transcriber`, `LocalSherpa` running Parakeet-TDT 0.6B v3 int8 on the CPU on its own thread, one utterance at a time, `mic` and `system` in arrival order.
2. `stt/models.rs`: a catalogue (Parakeet first, Whisper turbo second) with file names, sizes, SHA-256 and the pinned revision; a downloader with HTTP range resume, a `.part` file, a hash check before the rename, and a re-download when the hash is wrong; `model:download` events; cancel. Models live in the app data folder under `models/`.
3. The app runs with no model: capture and recording still work, the transcript is off and the live screen says so (the model-missing banner).
4. Tests: SHA mismatch rejects a file; resume from a partial file against a local test server; catalogue paths. A transcription test on a short WAV runs only when the model is on disk, so CI does not download 670 MB.
5. A first run of the RTF bench here, not in step 7, because CPU or GPU is decided by that number.
6. New dependencies: `sherpa-onnx` or `sherpa-rs` (question 1), `hound`, `reqwest`, `sha2`, `ulid`.

### Step 3 — Session, audio on disk, SQLite
1. `session/mod.rs`: idle → recording → paused → stopped; the meeting clock (paused time does not count); segment ids (`s_` + ULID); `recording:state` once a second and on every change. Commands `create_meeting`, `start`, `pause`, `resume`, `stop`, `list_devices`, `set_devices`, `set_stt`, `download_model`.
2. `audio/writer.rs`: 10 s WAV files per source (16 kHz, mono, 16-bit, what the recogniser heard) under `meetings/{id}/audio/{source}/`, the header rewritten every second so a kill loses at most the last second. About 115 MB an hour per source.
3. `store/`: the schema of ARCHITECTURE §3.1 as migrations, FTS5 on segment text, WAL mode. Rust writes meetings, segments and the chunk index as they happen, so they survive a dead window. The map (topics, cards, suggestions) is written by a new `SqliteAdapter` in `src/engine/` through `@tauri-apps/plugin-sql`, one transaction per commit, undo and redo included. `MemoryAdapter` stays for tests and the `?screen=` fixtures, which run without Tauri.
4. Live segments go into the engine the replay harness already feeds, so the map builds during a real meeting; the structurer's silence trigger is ticked from the meeting clock. The webview may then call Ollama on `127.0.0.1:11434` and nothing else (CSP).
5. Tests: state machine transitions; a chunk file cut short mid-write is repaired; adapter round trip (load equals what was persisted, undo included) against an in-memory SQLite; FTS query.

### Step 4 — Status strip and transcript panel
1. Status strip (UI_SPEC §2.1): indicator with elapsed time, PAUSED in grey, 300 ms hold to pause and one click to resume; agenda chips that scroll the map to their column; a level meter for the laptop; the `silent | speaking` toggle shown but fixed to silent until M3; the privacy pill reading `local`; the gear.
2. Transcript panel: time column in mono, source label, text; follows live text until the user scrolls up, then a "Jump to live" button; a search box over the meeting (FTS). Click a segment to play its span.
3. Where it goes is question 3 (L2). My proposal: the right column under the Pins rail, as a `Transcript` tab that the scribe panel joins as a second tab in M3.
4. The screens the manual test cannot run without (L3), in their smallest form: a Pre-meeting sheet (title, agenda, consent line, Start recording), Settings with the Audio and Speech tabs only, and Home listing meetings from SQLite. `pnpm tauri dev` then reaches the live screen through New meeting.
5. Error states: no microphone (banner with "Open audio settings", recording refuses to start), model missing (banner with "Download model", recording still allowed).
6. Screenshot states added: `paused`, `nomic-error`, `model-missing`, plus `premeeting`, `settings-audio`, `settings-speech`, `home-list`. `live` now includes the strip, the transcript and the timeline. Playwright: jump-to-live appears and works; hold-to-pause.

### Step 5 — Timeline
1. Rust computes waveform peaks as chunks close (20 points a second) and sends them batched; wavesurfer draws them with the Regions plugin. A one-hour spike first to confirm wavesurfer 8 draws from peaks alone and redraws a growing recording cheaply.
2. Playback is in Rust (`seek_play`, `play_span`, as ARCHITECTURE §2 lists them), reading the chunk files; the playhead comes back as an event. Transport, `Space`, `[`, `]`, `H`.
3. While the recording plays back during a live meeting, system audio is not transcribed, or the meeting would hear and transcribe itself.
4. Highlights: drag a region, name it, it is stored in `highlights` and becomes a quote card under the active topic (undoable). A click on a card seeks to its first segment and outlines the card while it plays (left open by M1).
5. Speaker bands: one strip per source (`laptop`, `system`), labels only.
6. Tests: peak maths in Rust; Playwright on a fixture: click seeks, a dragged region makes a quote card. Seek latency is logged in-process.

### Step 6 — Recovery
1. On launch, a meeting with no end time is unfinished: Home shows "Recover meeting <title>?" with Recover and Not now. Nothing is ever deleted by declining.
2. Recover: repair the last chunk of each source, rebuild the chunk index and peaks, transcribe any audio after the last saved segment, load the map from SQLite, mark the meeting stopped at the last chunk.
3. Tests: Rust unit tests for repair and re-index. Then the real thing: record from the file source, kill the process from outside at a known time, relaunch, compare.

### Step 7 — Bench
`scripts/bench_stt.ps1` (TEST_PLAN §1) runs a small Rust binary: real-time factor, per-utterance latency (median and 95th percentile), peak memory, for Parakeet at 2, 4 and 6 threads, and for Whisper turbo if it is on disk. Results into this file.

### Questions for Matt
1. **`sherpa-rs` or the official `sherpa-onnx` crate?** CLAUDE.md and BUILD_PLAN name `sherpa-rs`, which is now archived. I recommend the official crate: same engine, maintained, Apache-2.0, and M3's wake word and Kokoro are in it. It changes one line of the stack description.
2. **Eleven vendored crates, one trimmed.** Is vendoring the whole dependency set at one commit fine, with `audio-utils` cut down to avoid MPL-2.0 Symphonia? The alternative keeps `audio-utils` whole and accepts MPL-2.0 as a dependency licence.
3. **Transcript panel place (L2):** a tab in the right column under Pins, shared with the scribe panel from M3?
4. **Minimal Pre-meeting, Settings (Audio, Speech) and Home list in M2 (L3)?** TEST_PLAN §4 starts with them. Without them the test has to be driven by a dev-only shortcut.
5. **Live map in M2?** Step 3.4 wires real segments into the structurer with local Ollama. It is not in the M2 gate, but saved topics and cards cannot be shown without it.
6. **Pause (L4):** UI_SPEC's 300 ms hold to pause, one click to resume. Keep?
7. **Downloads to approve:** Parakeet v3 int8, 670 MB from Hugging Face, needed. Whisper turbo int8, 1,037 MB, only to prove the second catalogue entry and bench it; say no and it stays an untested entry. Building also fetches ONNX Runtime and the sherpa-onnx libraries (about 100 MB, once).
8. **Sound from the PC during my tests.** To test loopback I play synthetic speech (Windows' built-in voice reading the fixture) through the default output, a few minutes at a time. Fine, or headphones-only hours?
9. **Labels without diarization:** I plan `Room` for the laptop microphone and `System audio` for loopback. Say if you want other words.

### What needs Matt at the PC
- A working microphone, and which device to use. I can see an endpoint, not whether it hears the room.
- TEST_PLAN §4 itself: the 60-minute meeting with real speech and a podcast through the speakers, the two talk-overs (echo cancellation: no doubled text), the stopwatch on ten segments, the Task Manager memory readings, the kill at 45 minutes and the relaunch, and listening to the timeline play.
- A real recording or two with the team's accents, if the default model is to be chosen from numbers (DECISIONS 2026-11-17).

### What I can verify without Matt
- Everything automated: unit tests, Playwright, the screenshots in both themes, Windows CI.
- The whole pipeline on synthetic speech: the file source for the microphone path, and real WASAPI loopback for the system path. That gives measured segment latency, a 60-minute soak with memory readings, a forced kill and recovery, seek latency, and the RTF bench. It does not prove echo cancellation or a real room, and it is not the gate.

### Risks
- Two ONNX Runtimes in one process (step 1 spike). Way out: sherpa-onnx as shared libraries, or Silero through sherpa-onnx with only AEC on `ort`.
- Parakeet on the Ryzen 5 2600's CPU may not hold ≤ 2 s on long utterances. Ways out, in order: more threads, the 15 s soft cut, a GPU build (DirectML or CUDA, with 4 GB of VRAM already Ollama's).
- Anarlog's Windows capture is the newer of its platforms (DECISIONS 2026-11-17). Way out: Meetily's path.
- The release build's webview origin (`http://tauri.localhost`) may be refused by Ollama's default CORS list; `pnpm tauri dev` is not affected. Way out: send the structurer's calls through Rust.
- CI has no sound device and gets slower with two native downloads; capture is kept behind a trait so tests never open a device.

### Out of scope for M2
Diarization and named speakers, phones, the scribe panel and hotkey, Speechmatics, the other Settings tabs, the end screen, retention, the installer.

## Open spec questions

Raised at kickoff, not yet answered. Fix them in the docs before the session that needs them.

### Golden test
G1–G6 are answered (2026-11-17): see `docs/DECISIONS.md` and the scoring rules in `docs/TEST_PLAN.md` §2.

### Later milestones
- **L1** Answered (2026-11-17): a non-local AI provider is cloud mode. The exact confirmation copy is still to be written with the Settings AI tab.
- **L2 (M2)** PRD F3.5 and M2 require a transcript panel; the UI_SPEC §2 layout has no place for it.
- **L3** No milestone owns: Home list and search, the Pre-meeting sheet, the Settings shell, Speechmatics cloud transcription, the Ctrl+K palette, solo mode, the minimum-spec check. M2's manual test already needs the first three.
- **L4** Pause is "one click" and "within 300 ms", but the status strip uses a 300 ms hold-to-confirm.
- **L5** "No red except the indicator" against Start recording turning red on hover and the phone's red-outline Pause.
- **L6 (M3)** The wake-word chime against silent group mode.
- **L7 (M4)** "QR with a one-time token" against one code per meeting that mints per-phone tokens.
- **L8** Research is a TS file in ARCHITECTURE §3.3 but fetches through Rust. (The golden test's path is settled: `src/engine/golden/`, and BUILD_PLAN and TEST_PLAN now say so.)
