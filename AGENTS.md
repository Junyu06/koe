# Agent Guidelines

Koe is a minimalist, open-source (MIT) fork of [OpenWhispr](https://github.com/OpenWhispr/openwhispr) focused solely on desktop voice dictation with optional screen and recent-activity context for cleanup.

## Reading Order

1. This file (`AGENTS.md`).
2. `AGENTS.local.md` in the repository root, if present (gitignored local machine notes).

## Product Boundaries

- **Strip down, do not rewrite.** Keep OpenWhispr's proven dictation pipeline intact (floating indicator, custom dictionary, cleanup prompt, auto-paste with clipboard restore, audio retention, microphone, media pause, audio cues, model selectors).
- **Stay focused on dictation.** Do not reintroduce removed upstream features: notes, meeting recording/AEC, chat/assistant mode, file upload/import, mobile app, translation mode, accounts, billing, cloud sync, teams/workspaces, leaderboards, enterprise policy UI, auto-updater, or onboarding wizards.
- **Keep upstream attribution.** Preserve OpenWhispr's git history, license, and source attribution in `README.md` and `LICENSE`, while using `Koe` in user-facing UI, menus, and permission prompts.
- **Keep UI minimal.** Settings under AI Models are strictly two sections: Speech to Text, and Language Model (cleanup model plus its context: a "Recent Activity" toggle and a "Screen Content" toggle with permission card, Capture Area and Include Previous Window). The context rules are editable as the Context Prompt in Prompt Studio. Prefer short labels over prose, worded like macOS System Settings.
- **Screen context goes straight to the cleanup model.** Screenshots taken when dictation starts and stops (the second dropped when nothing changed) ride as labeled images beside the transcript in one cleanup request. There is no separate vision model or intermediate screen summary. Screen content may only fix names, terms and misheard words; cleanup never answers it or adds it to the output.

## Upstream Sync

Upstream: `https://github.com/OpenWhispr/openwhispr.git` (branch `main`).

Sync selectively. Keep `model-registry/` and the core speech-to-text and streaming transcription engines close to upstream so new models and STT fixes can be ported cleanly.

- Fetch without merging: `git fetch https://github.com/OpenWhispr/openwhispr.git main`, then compare only these paths against `FETCH_HEAD`: `model-registry/`, `src/models/`, the transcription and streaming helpers in `src/helpers/` (`*Transcription.js`, `*Streaming.js`, `whisper*.js`, `parakeet*.js`, `dictationStreamingRouting.js`, `realtimeTokenProviders.js`) and `resources/macos-parakeet-coreml/`. For example: `git diff HEAD FETCH_HEAD -- model-registry/ src/models/`.
- Cherry-pick or port the relevant commits one by one, then run the full checks below.
- Model registry entries are matched against `openwhisprVersion` in `package.json` (the upstream release the STT engine matches), not against Koe's own `version`. When you port registry or STT changes from a newer upstream release, raise `openwhisprVersion` to that release.
- Never merge or rebase onto the whole upstream branch. It would bring back removed features: mobile app, notes, meetings, billing, accounts, and cloud services.

## Repository Hygiene

- Write code, comments, commit messages, and repository documentation in English.
- Never commit personal paths, machine-specific configs, credentials, signing identities, internal notes, or private discussion logs. This repository is maintained for public open-source release.
- Keep commits small and clean. Do not leave dead code or leftover UI copy from removed features.

## Build and Verification

Requires Node.js >= 24.

- Typecheck: `npm run typecheck`
- Lint and format check: `npm run format:check`
- Tests: `node --import tsx --test --test-force-exit --test-timeout=120000 "test/**/*.test.js" "model-registry/test/*.test.cjs"`
- Unpacked local build: `npm run prepack && npm run pack`

Always verify changes with typecheck, relevant tests, and a real UI check before reporting done.
