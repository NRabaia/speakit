import { useCallback, useEffect, useRef, useState } from "react";

type RecognitionStatus = "idle" | "listening" | "unsupported";

// Word-level timing for karaoke-style subtitle export. startMs/endMs are
// absolute performance.now() values, same clock as the chunk bracket, so
// callers can convert to session-relative offsets without bookkeeping.
export interface RecognitionWord {
  text: string;
  startMs: number;
  endMs: number;
}

interface UseAiRecognitionOptions {
  // startMs/endMs are absolute performance.now() values bracketing the audio
  // that produced this transcript chunk. Used by callers to build accurate
  // subtitle cues that line up with the spoken audio. The optional `words`
  // array carries per-word timing (whisper-1 verbose_json) — callers that
  // want word-level subtitles can slice it directly.
  onFinalTranscript: (
    text: string,
    startMs: number,
    endMs: number,
    words?: RecognitionWord[],
  ) => void;
  language?: string;
  chunkMs?: number;
  onError?: (msg: string) => void;
}

// Map a BCP-47 like "en-US" to the ISO-639-1 hint Whisper expects.
function toIso639(lang?: string): string | undefined {
  if (!lang) return undefined;
  const base = lang.split("-")[0];
  return base.length === 2 ? base : undefined;
}

function pickMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  // Try formats in priority order: webm/opus is best for Chrome/Firefox,
  // mp4 is what Safari produces, ogg is a last-resort.
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

// Premium dictation hook: drives MediaRecorder, slices the stream into
// ~5s chunks, posts each chunk to /api/stt and emits the final transcript.
// Works on any browser with MediaRecorder support (Chrome, Firefox, Safari).
export function useAiRecognition({
  onFinalTranscript,
  language,
  chunkMs = 5000,
  onError,
}: UseAiRecognitionOptions) {
  const [status, setStatus] = useState<RecognitionStatus>(() =>
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia
      ? "idle"
      : "unsupported",
  );

  const wantListeningRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string>("");
  const cycleTimerRef = useRef<number | null>(null);
  const onFinalRef = useRef(onFinalTranscript);
  const onErrorRef = useRef(onError);
  const langRef = useRef(language);
  // Sequence numbers + a pending-results buffer so transcripts always emit in
  // recording order, even if Whisper responses come back out of order.
  const nextChunkIdRef = useRef(0);
  const nextEmitIdRef = useRef(0);
  const pendingResultsRef = useRef<
    Map<
      number,
      { text: string; startMs: number; endMs: number; words?: RecognitionWord[] }
    >
  >(new Map());
  // performance.now() captured when each chunk's recorder spawned, indexed
  // by chunk id, so emitted transcripts carry the correct audio bracket.
  const chunkStartsRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  }, [onFinalTranscript]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  useEffect(() => {
    langRef.current = language;
  }, [language]);

  // Drain any chunks whose predecessor has already emitted, so the visible
  // transcript appends in strict recording order regardless of upload order.
  const drainEmitQueue = useCallback(() => {
    const pending = pendingResultsRef.current;
    while (pending.has(nextEmitIdRef.current)) {
      const entry = pending.get(nextEmitIdRef.current)!;
      pending.delete(nextEmitIdRef.current);
      nextEmitIdRef.current += 1;
      if (entry.text) {
        onFinalRef.current(entry.text, entry.startMs, entry.endMs, entry.words);
      }
    }
  }, []);

  // Upload one chunk as multipart/form-data. Each chunk gets a monotonically
  // increasing id assigned at recording time; results are buffered and
  // released in order so an out-of-order Whisper response can't corrupt the
  // transcript.
  const uploadChunk = useCallback(
    async (blob: Blob, id: number) => {
      const startMs = chunkStartsRef.current.get(id) ?? performance.now();
      const endMs = performance.now();
      chunkStartsRef.current.delete(id);
      // Filter silence/clicks AFTER taking an id so the queue stays contiguous.
      if (blob.size < 800) {
        pendingResultsRef.current.set(id, { text: "", startMs, endMs });
        drainEmitQueue();
        return;
      }
      const iso = toIso639(langRef.current);
      // Always request word-level timestamps — server falls back to chunk-only
      // text gracefully if the upstream model can't provide them, and the
      // extra payload is tiny.
      const params = new URLSearchParams({ words: "1" });
      if (iso) params.set("language", iso);
      const url = `/api/stt?${params.toString()}`;
      const ext = (blob.type.split("/")[1] || "webm").split(";")[0];
      const fd = new FormData();
      fd.set("file", blob, `chunk-${id}.${ext}`);
      if (iso) fd.set("language", iso);
      fd.set("words", "1");
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "X-Speakit-Client": "1" },
          body: fd,
        });
        if (!res.ok) {
          let msg = `Dictation failed (${res.status})`;
          if (res.status === 503) {
            msg =
              "Premium dictation unavailable — the OpenAI integration is not configured.";
          } else {
            try {
              const data = await res.json();
              if (data?.error) msg = String(data.error);
            } catch {}
          }
          onErrorRef.current?.(msg);
          // Skip this slot so subsequent chunks can still emit.
          pendingResultsRef.current.set(id, { text: "", startMs, endMs });
          drainEmitQueue();
          return;
        }
        const data = (await res.json()) as {
          text?: string;
          words?: Array<{ text?: string; start?: number; end?: number }>;
        };
        const text = (data.text || "").trim();
        // Convert per-word timings (seconds, relative to the audio chunk) to
        // absolute performance.now() ms by anchoring at the chunk's recorded
        // startMs. End-of-chunk words may extend a few ms past endMs — leave
        // them be and let the consumer clamp if needed.
        const words: RecognitionWord[] | undefined = Array.isArray(data.words)
          ? data.words
              .filter(
                (w): w is { text: string; start: number; end: number } =>
                  !!w &&
                  typeof w.text === "string" &&
                  typeof w.start === "number" &&
                  typeof w.end === "number" &&
                  isFinite(w.start) &&
                  isFinite(w.end),
              )
              .map((w) => ({
                text: w.text,
                startMs: startMs + Math.max(0, w.start) * 1000,
                endMs: startMs + Math.max(w.start, w.end) * 1000,
              }))
          : undefined;
        pendingResultsRef.current.set(id, { text, startMs, endMs, words });
        drainEmitQueue();
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Dictation upload failed";
        onErrorRef.current?.(msg);
        pendingResultsRef.current.set(id, { text: "", startMs, endMs });
        drainEmitQueue();
      }
    },
    [drainEmitQueue],
  );

  // Clean up timers, recorder, and tracks. Safe to call multiple times.
  const teardown = useCallback(() => {
    if (cycleTimerRef.current !== null) {
      window.clearInterval(cycleTimerRef.current);
      cycleTimerRef.current = null;
    }
    try {
      recorderRef.current?.stop();
    } catch {}
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    chunksRef.current = [];
  }, []);

  const start = useCallback(async () => {
    if (wantListeningRef.current || status === "unsupported") return;
    wantListeningRef.current = true;
    // Reset chunk-ordering state so a new dictation session starts clean.
    nextChunkIdRef.current = 0;
    nextEmitIdRef.current = 0;
    pendingResultsRef.current.clear();
    chunkStartsRef.current.clear();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = pickMimeType();
      mimeRef.current = mime;

      // Spawn a fresh recorder per cycle so each chunk is a self-contained
      // file (with proper container headers) that Whisper can decode.
      const spawnRecorder = () => {
        if (!streamRef.current || !wantListeningRef.current) return;
        const rec = mime
          ? new MediaRecorder(streamRef.current, { mimeType: mime })
          : new MediaRecorder(streamRef.current);
        recorderRef.current = rec;
        chunksRef.current = [];
        // Reserve this chunk's id + start time NOW so order tracking lines
        // up with the recording timeline (uploadChunk runs much later).
        const chunkId = nextChunkIdRef.current++;
        chunkStartsRef.current.set(chunkId, performance.now());
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
        };
        rec.onstop = () => {
          const parts = chunksRef.current;
          chunksRef.current = [];
          if (parts.length === 0) {
            // Empty chunk — still emit a placeholder so the queue advances.
            const startMs = chunkStartsRef.current.get(chunkId) ?? performance.now();
            chunkStartsRef.current.delete(chunkId);
            pendingResultsRef.current.set(chunkId, {
              text: "",
              startMs,
              endMs: performance.now(),
            });
            drainEmitQueue();
            return;
          }
          const type = parts[0].type || mime || "audio/webm";
          const blob = new Blob(parts, { type });
          uploadChunk(blob, chunkId);
        };
        rec.onerror = () => {
          onErrorRef.current?.("Recorder error — stopping dictation");
          wantListeningRef.current = false;
          teardown();
          setStatus("idle");
        };
        rec.start();
      };

      spawnRecorder();
      setStatus("listening");

      // Every chunkMs, stop the current recorder (which fires onstop → upload)
      // and immediately spawn a new one. This keeps perceived latency under
      // the chunk size while staying compatible with browsers that don't
      // honour MediaRecorder.start(timeslice) semantics correctly.
      cycleTimerRef.current = window.setInterval(() => {
        if (!wantListeningRef.current) return;
        try {
          recorderRef.current?.stop();
        } catch {}
        // Defer the respawn slightly so onstop fires first.
        window.setTimeout(() => {
          if (wantListeningRef.current) spawnRecorder();
        }, 50);
      }, chunkMs);
    } catch (err: unknown) {
      wantListeningRef.current = false;
      teardown();
      setStatus("idle");
      const msg =
        err instanceof Error
          ? err.message
          : "Microphone access denied or unavailable";
      onErrorRef.current?.(msg);
    }
  }, [status, chunkMs, uploadChunk, teardown]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    teardown();
    setStatus("idle");
  }, [teardown]);

  const toggle = useCallback(() => {
    if (status === "listening") stop();
    else start();
  }, [status, start, stop]);

  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      teardown();
    };
  }, [teardown]);

  return { status, start, stop, toggle };
}
