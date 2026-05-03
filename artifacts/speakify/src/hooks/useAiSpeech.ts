import { useState, useRef, useCallback, useEffect } from "react";

export const AI_VOICES = [
  { id: "alloy", label: "Alloy — neutral, balanced" },
  { id: "echo", label: "Echo — calm, clear" },
  { id: "fable", label: "Fable — warm storyteller" },
  { id: "onyx", label: "Onyx — deep, resonant" },
  { id: "nova", label: "Nova — bright, friendly" },
  { id: "shimmer", label: "Shimmer — soft, gentle" },
] as const;

export type AiVoice = (typeof AI_VOICES)[number]["id"];

interface UseAiSpeechOptions {
  voice: AiVoice;
  rate: number;
  onError?: (msg: string) => void;
}

// Premium TTS without true streaming: the upstream proxy doesn't expose
// audio/speech and refuses streamed MP3, so we approximate by splitting
// the input into sentence-sized chunks, fetching them in parallel and
// playing them sequentially. The first chunk is small so playback starts
// in ~1s even for long passages; later chunks are pre-fetched so there
// is no audible gap. Speed is applied via audio.playbackRate so we don't
// re-render server-side. Pause/Stop/Resume act on the active chunk.
const CHUNK_MAX_CHARS = 280;
const FETCH_CONCURRENCY = 3;

export function splitIntoChunks(
  text: string,
  max = CHUNK_MAX_CHARS,
): string[] {
  const out: string[] = [];
  // Sentence-ish segments with delimiters preserved, plus standalone
  // newline runs so paragraph breaks become natural chunk boundaries.
  const segments =
    text.match(/[^.!?\n\r]+[.!?]+|[^.!?\n\r]+(?=\n|\r|$)|[\n\r]+/g) || [text];
  let buf = "";
  const flush = () => {
    const t = buf.trim();
    if (t) out.push(t);
    buf = "";
  };
  for (const seg of segments) {
    if (!seg) continue;
    if (buf.length > 0 && buf.length + seg.length > max) {
      flush();
    }
    buf += seg;
    // A single segment longer than max gets hard-split on the nearest
    // comma or whitespace so we still hit the latency budget.
    while (buf.length > max * 1.7) {
      let cut = buf.lastIndexOf(", ", max);
      if (cut < max * 0.4) cut = buf.lastIndexOf(" ", max);
      if (cut < max * 0.4) cut = max;
      out.push(buf.slice(0, cut + 1).trim());
      buf = buf.slice(cut + 1).trimStart();
    }
  }
  flush();
  return out.filter(Boolean);
}

interface PlaySession {
  chunks: string[];
  blobs: (Blob | null)[];
  blobPromises: Promise<Blob>[];
  // Object URL for the chunk currently bound to the audio element. We
  // only keep one alive at a time during playback so memory stays small;
  // the download URL is built separately from the full blob list.
  activeUrl: string | null;
  playIdx: number;
  aborted: boolean;
  ctrls: AbortController[];
}

export function useAiSpeech({ voice, rate, onError }: UseAiSpeechOptions) {
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string>("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sessionRef = useRef<PlaySession | null>(null);
  // Latest rate kept in a ref so chunk advances pick it up without
  // depending on stale callback closures.
  const rateRef = useRef(rate);
  useEffect(() => {
    rateRef.current = rate;
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate]);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // Forward declaration via ref so the audio element's onended (set up
  // in ensureAudio) can call into the latest playNext implementation.
  const playNextRef = useRef<() => void>(() => {});

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const a = new Audio();
      a.preload = "auto";
      a.onplay = () => {
        setIsPlaying(true);
        setIsPaused(false);
      };
      a.onpause = () => {
        // Natural end-of-chunk also fires pause; onended advances and
        // will re-set isPlaying=true for the next chunk, so we only
        // mark paused on user-initiated pauses.
        if (!a.ended) {
          setIsPlaying(false);
          setIsPaused(true);
        }
      };
      a.onended = () => {
        playNextRef.current();
      };
      a.onerror = () => {
        setIsPlaying(false);
        setIsPaused(false);
        onErrorRef.current?.("Audio playback failed");
      };
      audioRef.current = a;
    }
    return audioRef.current;
  }, []);

  const teardownSession = useCallback((revokeDownload: boolean) => {
    const s = sessionRef.current;
    if (s) {
      s.aborted = true;
      s.ctrls.forEach((c) => {
        try {
          c.abort();
        } catch {
          // ignore
        }
      });
      if (s.activeUrl) {
        URL.revokeObjectURL(s.activeUrl);
        s.activeUrl = null;
      }
      sessionRef.current = null;
    }
    if (revokeDownload) {
      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    }
  }, []);

  const stop = useCallback(() => {
    teardownSession(false);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      try {
        audioRef.current.load();
      } catch {
        // ignore
      }
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsLoading(false);
  }, [teardownSession]);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const resume = useCallback(() => {
    audioRef.current?.play().catch(() => {
      onErrorRef.current?.("Could not resume — tap Play to retry");
    });
  }, []);

  const speak = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      stop();

      const chunks = splitIntoChunks(trimmed);
      if (chunks.length === 0) return;

      setLastText(trimmed);
      setIsLoading(true);

      // Build per-chunk promises ahead of time so the playback driver
      // can await any chunk regardless of fetch ordering.
      const resolvers: Array<{
        resolve: (b: Blob) => void;
        reject: (e: Error) => void;
      }> = [];
      const blobPromises: Promise<Blob>[] = chunks.map(
        (_, i) =>
          new Promise<Blob>((resolve, reject) => {
            resolvers[i] = { resolve, reject };
          }),
      );
      // Swallow unhandled rejections; the playback driver awaits these
      // directly and surfaces errors there.
      blobPromises.forEach((p) => {
        p.catch(() => {});
      });

      const session: PlaySession = {
        chunks,
        blobs: new Array<Blob | null>(chunks.length).fill(null),
        blobPromises,
        activeUrl: null,
        playIdx: 0,
        aborted: false,
        ctrls: [],
      };
      sessionRef.current = session;

      // Worker pool: each worker pops the next chunk index from a shared
      // cursor and fetches it. FETCH_CONCURRENCY caps simultaneous
      // requests so we don't trip the server rate limit on long inputs.
      let cursor = 0;
      const workerCount = Math.min(FETCH_CONCURRENCY, chunks.length);
      const failSession = (msg: string) => {
        if (session.aborted) return;
        session.aborted = true;
        session.ctrls.forEach((c) => {
          try {
            c.abort();
          } catch {
            // ignore
          }
        });
        for (const r of resolvers) {
          try {
            r.reject(new Error(msg));
          } catch {
            // already settled
          }
        }
        onErrorRef.current?.(msg);
        if (sessionRef.current === session) {
          setIsLoading(false);
          setIsPlaying(false);
          setIsPaused(false);
        }
      };

      const runWorker = async () => {
        while (!session.aborted) {
          const idx = cursor++;
          if (idx >= chunks.length) return;
          const ctrl = new AbortController();
          session.ctrls.push(ctrl);
          try {
            const res = await fetch("/api/tts", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Speakit-Client": "1",
              },
              body: JSON.stringify({ text: chunks[idx], voice }),
              signal: ctrl.signal,
            });
            if (session.aborted) return;
            if (!res.ok) {
              let msg = `TTS failed (${res.status})`;
              if (res.status === 503) {
                msg =
                  "Premium voices unavailable — the OpenAI integration is not configured on this server.";
              } else {
                try {
                  const data = await res.json();
                  if (data?.error) msg = String(data.error);
                } catch {
                  // ignore
                }
              }
              failSession(msg);
              return;
            }
            const blob = await res.blob();
            if (session.aborted) return;
            session.blobs[idx] = blob;
            resolvers[idx].resolve(blob);
            // Once every chunk is in, stitch them into a single MP3
            // for download. MP3 frames concatenate cleanly so the
            // resulting blob is a valid file.
            if (session.blobs.every((b) => b)) {
              const all = new Blob(session.blobs as Blob[], {
                type: "audio/mpeg",
              });
              const url = URL.createObjectURL(all);
              if (sessionRef.current === session) {
                setAudioUrl((prev) => {
                  if (prev) URL.revokeObjectURL(prev);
                  return url;
                });
              } else {
                URL.revokeObjectURL(url);
              }
            }
          } catch (err: unknown) {
            if ((err as { name?: string })?.name === "AbortError") return;
            const msg =
              err instanceof Error
                ? err.message
                : "Failed to fetch premium voice";
            failSession(msg);
            return;
          }
        }
      };
      for (let w = 0; w < workerCount; w++) {
        void runWorker();
      }

      // Playback driver — awaits the next chunk's blob, swaps it into
      // the audio element, and plays. Called both for chunk 0 (below)
      // and from the audio element's onended handler for subsequent
      // chunks.
      const playNext = async () => {
        const s = sessionRef.current;
        if (!s || s !== session) return;
        if (s.aborted) return;
        const idx = s.playIdx;
        if (idx >= s.chunks.length) {
          setIsPlaying(false);
          setIsPaused(false);
          // Keep the session attached so audioUrl (download) stays
          // associated with the most recent speak().
          return;
        }
        let blob: Blob;
        try {
          blob = await s.blobPromises[idx];
        } catch {
          // Errors are surfaced by failSession; just bail out here.
          return;
        }
        if (s.aborted || sessionRef.current !== s) return;
        // Swap blob URLs: revoke the previous chunk's URL before
        // creating the new one so we don't leak across long playlists.
        const newUrl = URL.createObjectURL(blob);
        const prevUrl = s.activeUrl;
        s.activeUrl = newUrl;
        const audio = ensureAudio();
        audio.src = newUrl;
        audio.playbackRate = rateRef.current;
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        try {
          await audio.play();
          if (idx === 0) setIsLoading(false);
        } catch (e) {
          if ((e as { name?: string })?.name === "AbortError") return;
          const msg =
            e instanceof Error ? e.message : "Could not start playback";
          onErrorRef.current?.(msg);
          setIsLoading(false);
        }
      };

      playNextRef.current = () => {
        const s = sessionRef.current;
        if (!s || s !== session) {
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        s.playIdx += 1;
        if (s.playIdx >= s.chunks.length) {
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        void playNext();
      };

      await playNext();
    },
    [voice, stop, ensureAudio],
  );

  // Cleanup on unmount: abort everything and revoke any blob URLs.
  useEffect(() => {
    return () => {
      teardownSession(true);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
    };
  }, [teardownSession]);

  return {
    isLoading,
    isPlaying,
    isPaused,
    audioUrl,
    lastText,
    speak,
    pause,
    resume,
    stop,
  };
}
