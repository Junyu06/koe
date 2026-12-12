# Koe

Koe (声, "voice" in Japanese) is a minimal desktop dictation app. Press a hotkey, speak, and the cleaned-up text is pasted at your cursor.

Koe is a stripped-down fork of [OpenWhispr](https://github.com/OpenWhispr/openwhispr), released under the MIT License. It keeps OpenWhispr's dictation pipeline and removes everything else. No account, no subscription, no telemetry.

## Features

- **Dictation into any app.** Global hotkey, floating indicator, automatic paste that restores your clipboard, and a custom dictionary.
- **Speech to Text.** Local models (Whisper via whisper.cpp, NVIDIA Parakeet and more), cloud providers with your own API key (OpenAI, Groq and more), or your own self-hosted server.
- **Cleanup with a language model.** Removes filler words and fixes punctuation and transcription errors. Runs on a local model (llama.cpp), a cloud provider with your own API key (OpenAI, Anthropic, Google Gemini, Groq, OpenRouter), or any OpenAI-compatible server.
- **Recent Activity.** Optionally gives the cleanup model your last few dictations and recently used app and window titles as context.
- **Screen Content.** Optionally captures your screen when dictation starts and ends and sends the screenshots with the transcript, so names and on-screen terms come out spelled correctly. The screen is only used to fix words you said; its text is never added to the output. Requires a language model that accepts images.
- **Prompt Studio.** View, edit, and test the cleanup prompt and the context prompt.

## Privacy

Audio, transcripts, and screenshots go only to the providers you configure. With local models, they stay on your computer; Koe still goes online to download models and, unless you turn it off, to check for model list updates. Recent Activity is on and Screen Content is off by default; change either in **Settings → Language Model**.

Koe checks the public model list in the OpenWhispr repository on GitHub for new and retired models. Turning off **Model list updates** in **Settings → Privacy & Data** stops these checks; after you restart Koe, it uses only the list bundled with the app.

## Install

Releases include an Apple Silicon `.dmg`. Koe is not notarized, so macOS may block it the first time you open it. Move Koe to Applications, run the command below, then open it again:

```bash
xattr -cr /Applications/Koe.app
```

## Quick start

Requires Node.js 24 or later.

```bash
npm install
npm run dev
```

### Build locally

```bash
npm run prepack    # compile native helpers, download whisper.cpp, llama.cpp and sherpa-onnx binaries
npm run pack       # unpacked app in dist/
npm run build:mac  # macOS .dmg
```

Local builds are unsigned unless you configure your own code-signing identity for electron-builder.

### Checks

```bash
npm run typecheck
npm run format:check
node --import tsx --test --test-force-exit --test-timeout=120000 "test/**/*.test.js" "model-registry/test/*.test.cjs"
```

The model catalog lives in [`model-registry/`](model-registry/) and follows upstream OpenWhispr.

## Tech stack

Electron, React 19, TypeScript, Tailwind CSS v4, Vite, better-sqlite3, whisper.cpp, sherpa-onnx, onnxruntime-node, llama.cpp, shadcn/ui

## License

[MIT](LICENSE). Koe is based on OpenWhispr, Copyright (c) 2024 OpenWhispr Team. The original copyright and license notice is kept in [`LICENSE`](LICENSE).

## Acknowledgments

- **[OpenWhispr](https://github.com/OpenWhispr/openwhispr)**: the project Koe is forked from, including its dictation pipeline, model registry, and git history
- **[OpenAI Whisper](https://github.com/openai/whisper)** and **[whisper.cpp](https://github.com/ggerganov/whisper.cpp)**: speech recognition and local inference
- **[NVIDIA Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)**: fast multilingual speech recognition
- **[FluidAudio](https://github.com/FluidInference/FluidAudio)**: Core ML runtime for Parakeet on macOS
- **[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)**: cross-platform ONNX runtime for transducer models
- **[llama.cpp](https://github.com/ggerganov/llama.cpp)**: local language model inference
- **[Electron](https://www.electronjs.org/)**, **[React](https://react.dev/)**, and **[shadcn/ui](https://ui.shadcn.com/)**
