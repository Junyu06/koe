# Koe

A stripped-down, MIT-licensed fork of [OpenWhispr](https://github.com/OpenWhispr/openwhispr) focused on voice dictation and typing — with a little extra sauce.

Koe keeps OpenWhispr's dictation pipeline (global hotkey, local/cloud STT, LLM cleanup, auto-paste with clipboard restore, custom dictionary) and removes everything else. No accounts, no subscriptions, no telemetry.

**The extra sauce:** optional context for cleanup — your recent dictations and window titles, plus start/end screenshots sent straight to your cleanup model so names and on-screen terms come out spelled right. Audio, transcripts, and screenshots only go to the providers you configure.

## Install (macOS Apple Silicon)

Download the `.dmg` from [Releases](https://github.com/Junyu06/koe/releases), drag **Koe** to **Applications**, then run once (not notarized):

```bash
xattr -cr /Applications/Koe.app
```

## Quick Start

Requires Node.js 24+.

```bash
npm install
npm run dev
```

Build a local macOS `.dmg`:

```bash
npm run prepack && npm run build:mac
```

## License

[MIT](LICENSE) — based on [OpenWhispr](https://github.com/OpenWhispr/openwhispr) (Copyright (c) 2024 OpenWhispr Team).
