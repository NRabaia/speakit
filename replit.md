# SpeakIt

## Overview

pnpm workspace monorepo. The flagship artifact is **SpeakIt** — a free,
browser-native text-to-speech & speech-to-text web app, plus an Express API
server for tasks that require server-side capabilities (URL fetching, AI
chat).

## Artifacts

- `artifacts/speakify` — SpeakIt web app (Vite + React + Tailwind)
- `artifacts/api-server` — Express 5 API mounted under `/api`
- `artifacts/mockup-sandbox` — Vite preview server for canvas mockups

## Shipped features

- Core TTS (browser SpeechSynthesis) with voice/rate/pitch controls
- Core STT (browser SpeechRecognition) with multi-language support
- History panel (localStorage)
- Keyboard shortcuts
- Word-level reading highlighter (`onboundary` events → `currentCharIndex`/`spokenText`)
- Reader Mode — fetch any public URL or upload a `.txt` file (server route enforces SSRF protection)
- Timestamped transcripts → SRT / VTT subtitle export
- Voice Assistant chat — `/api/openai/chat` proxy to OpenAI (gpt-5.4) via
  Replit AI Integrations; replies are spoken aloud through browser TTS
- PWA, OG/SEO meta, robots.txt, sitemap.xml
- postMessage embedding API (`speakit:speak`/`speakit:stop` inbound,
  `speakit:transcript` outbound)
- Webhook config for forwarding final transcripts to a user-supplied URL

## Known limitation

- Server-side **MP3 export of arbitrary text** is not implemented. The Replit
  OpenAI integration proxy does not expose the speech (TTS) API, and browser
  SpeechSynthesis does not expose raw audio data. To enable MP3 export, add
  the ElevenLabs integration and wire a `/tts/mp3` endpoint that proxies to
  it. See the comment at the bottom of
  `artifacts/api-server/src/routes/openai.ts`.

## Stack

- pnpm workspaces, Node 24, TypeScript 5.9
- API: Express 5
- DB (available, not currently used by SpeakIt): PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)

## Key commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/speakify run dev` — run web app
- `pnpm --filter @workspace/api-server run dev` — run API server

## Environment

- `AI_INTEGRATIONS_OPENAI_BASE_URL` / `AI_INTEGRATIONS_OPENAI_API_KEY` —
  auto-provisioned by Replit AI Integrations (used by `/api/openai/chat`)

See the `pnpm-workspace` skill for workspace structure and conventions.
