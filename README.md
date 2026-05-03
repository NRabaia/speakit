# SpeakIt

> A free, browser‑native text‑to‑speech, speech‑to‑text, and voice‑assistant
> web app — built as a pnpm workspace monorepo on Replit.

SpeakIt runs almost entirely in the user's browser using the Web Speech APIs
(`speechSynthesis` + `SpeechRecognition`), and only reaches out to a small
Express API server for things the browser cannot do safely on its own:
fetching arbitrary public URLs (Reader Mode) and proxying chat / premium
dictation through the Replit AI Integrations layer.

---

## Table of contents

1. [Live features](#live-features)
2. [Repository layout](#repository-layout)
3. [Tech stack](#tech-stack)
4. [Local development](#local-development)
5. [Web app reference (`artifacts/speakify`)](#web-app-reference-artifactsspeakify)
6. [API server reference (`artifacts/api-server`)](#api-server-reference-artifactsapi-server)
7. [Embedding SpeakIt — postMessage & webhook API](#embedding-speakit--postmessage--webhook-api)
8. [Subtitle export formats](#subtitle-export-formats)
9. [Persistence (localStorage keys)](#persistence-localstorage-keys)
10. [Keyboard shortcuts](#keyboard-shortcuts)
11. [Environment variables](#environment-variables)
12. [Testing](#testing)
13. [Deployment](#deployment)
14. [Known limitations](#known-limitations)

---

## Live features

### Speech synthesis (TTS)
- Browser‑native voices via `window.speechSynthesis` — works offline, no API
  key required.
- Voice / rate / pitch / volume controls, language picker, and per‑voice
  language detection.
- **Reading highlighter** — `onboundary` events drive a word‑level highlight
  while text is read aloud.
- **Reading queue** — chain multiple snippets and play them sequentially.
- **Premium voices** (optional) — `useAiSpeech` hook + `/api/openai/tts`
  proxy can stream higher‑quality OpenAI voices when the AI Integrations key
  is configured.

### Speech recognition (STT / dictation)
- **Free engine** — `window.SpeechRecognition` (Chrome / Edge / Safari);
  interim + final results, multi‑language.
- **Premium engine** — `useAiRecognition` hook records `webm/opus` chunks
  through `MediaRecorder` and uploads them to `/api/stt`, which proxies to
  OpenAI Whisper. Chunks are sequenced server‑side so transcripts always
  emit in recording order.
- **Word‑level subtitle timing** (Task #18) — premium dictation requests
  `?words=1`, switching the upstream model to `whisper-1` with
  `verbose_json` + `timestamp_granularities[]=word`. Per‑word timestamps are
  anchored on each chunk's `performance.now()` start, then stored on each
  segment as session‑relative ms.

### Transcript editing & export
- Inline‑editable timestamped transcript segments — start / end / text edits
  are live, with split + merge.
- Export to `.srt`, `.vtt`, `.json`, or plain `.txt`. When a session
  contains word timing, two extra options unlock:
  - `.srt (per-word)` — one cue per word (karaoke style)
  - `.vtt (per-word)` — same content in WebVTT
- Segment edits keep word timing coherent: start/end edits re‑clamp the
  word array, splits distribute words by their own timing, merges
  concatenate when both sides have words and otherwise drop them to avoid
  misleading karaoke output.

### Reader Mode
- Paste any public URL or upload a `.txt` file — the API server fetches the
  page (with strict SSRF protection — see `routes/reader.ts`), strips it
  with Mozilla Readability + JSDOM, and streams it back paginated for
  comfortable read‑aloud.

### Voice Assistant chat
- Multi‑thread conversation panel backed by `/api/openai/chat`.
- OpenAI‑style tool / function calling support.
- Replies are spoken aloud through the same TTS pipeline (free or premium).

### Quality of life
- Auto‑copy + auto‑webhook fire on every finalized STT chunk.
- History panel (recent TTS snippets), keyboard shortcuts, dark / light /
  system theme.
- PWA manifest, OG/SEO meta, `robots.txt`, `sitemap.xml`.
- Embeddable: full inbound/outbound `postMessage` API for parent windows.

---

## Repository layout

```
.
├── artifacts/
│   ├── speakify/             # Vite + React + Tailwind web app  (path: /)
│   ├── api-server/           # Express 5 API mounted at         /api
│   └── mockup-sandbox/       # Vite preview server for canvas mockups
├── lib/                      # Shared workspace libraries
├── scripts/                  # Build / setup helpers
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── README.md
```

This is a **pnpm workspace** monorepo. Every artifact has a dedicated
workflow (see "Local development" below) and a unique preview path on
Replit. New work belongs to an existing artifact only when it shares the
same product, branding, and purpose.

---

## Tech stack

| Layer            | Tech                                                        |
| ---------------- | ----------------------------------------------------------- |
| Runtime          | Node.js 24, TypeScript 5.9                                  |
| Package manager  | pnpm workspaces                                             |
| Web app          | Vite 5, React 18, Tailwind CSS, Radix UI, lucide-react      |
| Routing          | wouter                                                      |
| API              | Express 5                                                   |
| Validation       | Zod (`zod/v4`), drizzle-zod                                 |
| DB (available)   | PostgreSQL + Drizzle ORM (not currently used by SpeakIt)    |
| API codegen      | Orval (from OpenAPI spec)                                   |
| AI               | Replit AI Integrations → OpenAI (gpt‑5.4, whisper‑1)        |
| Tests            | Playwright (e2e), `tsc --noEmit` (typecheck)                |

---

## Local development

```bash
# install once
pnpm install

# typecheck the whole workspace
pnpm run typecheck

# build everything
pnpm run build

# run the web app  (preview path: /)
pnpm --filter @workspace/speakify  run dev

# run the API server (preview path: /api)
pnpm --filter @workspace/api-server run dev

# run the canvas mockup sandbox
pnpm --filter @workspace/mockup-sandbox run dev
```

On Replit, each artifact has a pre‑configured workflow with the same
commands; restart them via the workspace UI rather than running them by
hand.

---

## Web app reference (`artifacts/speakify`)

```
src/
├── App.tsx                 # router shell (wouter)
├── main.tsx                # Vite entry
├── pages/
│   └── Home.tsx            # everything UI lives here
├── components/
│   ├── HistoryPanel.tsx
│   ├── QueuePanel.tsx
│   ├── ReaderMode.tsx
│   ├── ReadingHighlighter.tsx
│   ├── VoiceAssistant.tsx
│   ├── ThemeProvider.tsx
│   └── ui/…                # shadcn/ui primitives
├── hooks/
│   ├── useSpeech.ts        # browser TTS
│   ├── useAiSpeech.ts      # OpenAI TTS via /api/openai/tts
│   ├── useRecognition.ts   # browser STT
│   ├── useAiRecognition.ts # premium STT (Whisper) via /api/stt
│   ├── useHistory.ts       # localStorage history
│   └── useReadingQueue.ts  # queued read‑aloud
├── lib/                    # small client utilities
├── types/                  # ambient .d.ts
└── index.css               # Tailwind layers
```

`Home.tsx` is intentionally the single source of truth for SpeakIt's UI
state — TTS controls, dictation engine selection, transcript segments,
exports, voice assistant, embedded postMessage, webhook config. Everything
that can be tested in isolation lives in a hook or component file.

### `useAiRecognition` contract

```ts
export interface RecognitionWord {
  text: string;
  startMs: number;   // absolute performance.now() ms
  endMs:   number;
}

interface UseAiRecognitionOptions {
  onFinalTranscript: (
    text: string,
    startMs: number,
    endMs: number,
    words?: RecognitionWord[],
  ) => void;
  language?: string;     // BCP‑47 (e.g. "en-US")
  chunkMs?:  number;
  onError?:  (msg: string) => void;
}
```

Chunks are uploaded as `multipart/form-data` with `words=1` so the server
returns word‑level timing. End‑of‑chunk words occasionally extend a few ms
past the chunk bracket — `Home.tsx` clamps each word into the parent
segment's `[startMs, endMs]` window.

---

## API server reference (`artifacts/api-server`)

Mounted under `/api`. Routes live in `src/routes/`:

| Route                | Method | Purpose                                                       |
| -------------------- | ------ | ------------------------------------------------------------- |
| `/api/health`        | GET    | Liveness probe                                                |
| `/api/openai/chat`   | POST   | Proxy to OpenAI chat completions (tools / functions enabled) |
| `/api/openai/tts`    | POST   | Proxy to OpenAI text‑to‑speech (premium voices)               |
| `/api/stt`           | POST   | Proxy to OpenAI Whisper (multipart audio upload)              |
| `/api/reader/fetch`  | POST   | Fetch + Readability‑extract a public URL (SSRF‑guarded)       |

### `/api/stt` — premium dictation

`multipart/form-data` upload:

| Field      | Required | Notes                                                       |
| ---------- | -------- | ----------------------------------------------------------- |
| `file`     | yes      | audio chunk (`audio/webm;codecs=opus` or similar)           |
| `language` | no       | ISO‑639‑1 hint (e.g. `en`)                                  |
| `words`    | no       | `"1"` to request per‑word timestamps                        |

Query string accepts the same `language` and `words` parameters.

When `words=1` the route forwards to `whisper-1` with
`response_format=verbose_json` and `timestamp_granularities[]=word`, then
normalises the response to:

```jsonc
{
  "text": "hello world",
  "language": "en",
  "words": [
    { "text": "hello", "start": 0.00, "end": 0.50 },
    { "text": "world", "start": 0.60, "end": 1.20 }
  ]
}
```

Without `words=1` the route uses the lighter `gpt-4o-mini-transcribe`
model and returns just `{ text, language }` (the `words` array is `[]`).

### `/api/reader/fetch`

Body: `{ "url": "https://…" }`. The route:

1. Resolves the host through DNS, rejects private / link‑local / loopback
   ranges (SSRF protection).
2. Fetches with a short timeout and a strict size cap.
3. Runs Mozilla Readability against a JSDOM document.
4. Returns `{ title, byline, content, textContent, length, excerpt }`.

---

## Embedding SpeakIt — postMessage & webhook API

SpeakIt can be embedded in any page through an `<iframe>`. The parent
window can drive it and listen for transcript events.

### Inbound (parent → SpeakIt)

```js
iframe.contentWindow.postMessage(
  { type: "speakit:speak", text: "Hello from the parent window." },
  "*",
);

iframe.contentWindow.postMessage({ type: "speakit:stop" }, "*");
```

### Outbound (SpeakIt → parent)

```js
window.addEventListener("message", (e) => {
  if (e.data?.type === "speakit:transcript") {
    console.log(e.data.text, e.data.startMs, e.data.endMs);
  }
});
```

### Webhook

Set a webhook URL in the SpeakIt UI; every finalized STT chunk is `POST`ed
as JSON: `{ "text": "…", "startMs": 1234, "endMs": 5678, "words"?: […] }`.

---

## Subtitle export formats

The download menu offers:

| File              | Description                                      | Enabled when                  |
| ----------------- | ------------------------------------------------ | ----------------------------- |
| `.txt`            | Plain transcript text                            | text not empty                |
| `.srt`            | One cue per recognition chunk (segment‑level)    | ≥ 1 segment                   |
| `.vtt`            | Same as `.srt`, WebVTT format                    | ≥ 1 segment                   |
| `.json`           | Sessions metadata + segments + (optional) words  | ≥ 1 segment                   |
| `.srt (per-word)` | Karaoke‑style — one cue per word                 | ≥ 1 segment carries words[]   |
| `.vtt (per-word)` | Same as above, WebVTT format                     | ≥ 1 segment carries words[]   |

All cue timestamps are session‑relative milliseconds (pauses excluded).

---

## Persistence (localStorage keys)

| Key                        | Purpose                                              |
| -------------------------- | ---------------------------------------------------- |
| `speakit:segments:v1`      | `{segments, sessionStartIso, text?}` — transcript    |
| `speakit:history:v1`       | recent TTS snippets                                  |
| `speakit:settings:v1`      | voice / rate / pitch / language / theme / webhook    |
| `speakit:chat:threads:v1`  | Voice Assistant threads + messages                   |

All keys are namespaced and versioned; bump the suffix when changing the
shape.

---

## Keyboard shortcuts

| Action                     | Shortcut             |
| -------------------------- | -------------------- |
| Play / pause TTS           | `Space` (in textarea: `Ctrl/Cmd+Enter`) |
| Stop                       | `Esc`                |
| Toggle dictation           | `Ctrl/Cmd+Shift+M`   |
| Copy transcript            | `Ctrl/Cmd+Shift+C`   |
| Open Voice Assistant       | `Ctrl/Cmd+/`         |
| Toggle theme               | `Ctrl/Cmd+Shift+L`   |

(Defined in `Home.tsx` — kept central so they can't drift apart from the
buttons that trigger the same actions.)

---

## Environment variables

| Variable                              | Source            | Used by                          |
| ------------------------------------- | ----------------- | -------------------------------- |
| `AI_INTEGRATIONS_OPENAI_BASE_URL`     | Replit AI Integrations (auto) | `/api/openai/*`, `/api/stt`     |
| `AI_INTEGRATIONS_OPENAI_API_KEY`      | Replit AI Integrations (auto) | `/api/openai/*`, `/api/stt`     |
| `PORT`                                | Replit (auto, per artifact)   | every dev server                |
| `NODE_ENV`                            | runtime           | reader / cache headers           |

No secrets are ever read from the browser. The server proxies every
authenticated request.

---

## Testing

```bash
# typecheck everything
pnpm run typecheck

# full e2e suite for the web app
pnpm --filter @workspace/speakify run test:e2e
```

Notable test files under `artifacts/speakify/e2e/`:

- `transcript-export.spec.ts` — covers `.srt`/`.vtt`/`.json`/`.txt`
  exports, segment edit/split/merge/delete, and **per‑word** karaoke
  export (Task #18). Uses a fake `SpeechRecognition` mock + a localStorage
  fixture for word‑timed sessions.
- additional specs for reader mode, voice assistant threads, and webhook
  fan‑out.

---

## Deployment

The project deploys through Replit Deployments — the web app and API are
each their own service backed by a workflow. After the first deploy, push
to `main` (or trigger a deploy manually) to publish updates. See
`.replit` and the per‑artifact `artifact.toml` files for service config.

---

## Known limitations

- **MP3 export of arbitrary text** is not implemented end‑to‑end. The
  Replit OpenAI integration proxy does expose the speech (TTS) endpoint
  via `/api/openai/tts`, but raw MP3 download from arbitrary text is
  intentionally gated by the same proxy — to ship a "download as MP3"
  button, wire `useAiSpeech` to a `/tts/mp3` route or add the ElevenLabs
  integration. See the bottom of `artifacts/api-server/src/routes/openai.ts`.
- Browser `SpeechSynthesis` does not expose raw audio data, so the free
  engine cannot produce a downloadable file at all.
- Premium dictation always opts into `whisper-1` because the lighter
  `gpt-4o-mini-transcribe` model does not support `timestamp_granularities`.
  Latency / cost are slightly higher when premium dictation is enabled.

---

© SpeakIt — built on Replit.
