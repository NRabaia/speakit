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

// Premium TTS over a single NDJSON stream from /api/tts. The server
// orchestrates chunking so one playback = one rate-limit slot.

interface PlaySession {
  total: number;
  blobs: (Blob | null)[];
  blobPromises: Promise<Blob>[];
  resolvers: Array<{
    resolve: (b: Blob) => void;
    reject: (e: Error) => void;
  }>;
  activeUrl: string | null;
  // The index of the chunk currently playing or queued to start. Only
  // advanced by the audio element's onended handler; resume() always
  // (re)plays this exact index, never increments.
  playIdx: number;
  userPaused: boolean;
  aborted: boolean;
  ctrl: AbortController;
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

export function useAiSpeech({ voice, rate, onError }: UseAiSpeechOptions) {
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string>("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sessionRef = useRef<PlaySession | null>(null);

  const rateRef = useRef(rate);
  useEffect(() => {
    rateRef.current = rate;
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate]);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // Bound to the latest speak() call's playback driver so the audio
  // element's onended handler (installed once) routes to the right one.
  const onChunkEndedRef = useRef<() => void>(() => {});
  // Set by speak() so resume() can re-enter playback at session.playIdx.
  const playCurrentRef = useRef<() => void>(() => {});

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const a = new Audio();
      a.preload = "auto";
      a.onplay = () => {
        setIsPlaying(true);
        setIsPaused(false);
      };
      a.onpause = () => {
        if (!a.ended) {
          setIsPlaying(false);
          setIsPaused(true);
        }
      };
      a.onended = () => {
        onChunkEndedRef.current();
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
      s.ctrl.abort();
      for (const r of s.resolvers) r.reject(new Error("aborted"));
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
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsLoading(false);
  }, [teardownSession]);

  const pause = useCallback(() => {
    const s = sessionRef.current;
    if (s) s.userPaused = true;
    const a = audioRef.current;
    a?.pause();
    // Between chunks the element is already ended, so audio.pause() is
    // a no-op — flip UI state directly.
    if (a?.ended) {
      setIsPlaying(false);
      setIsPaused(true);
    }
  }, []);

  const resume = useCallback(() => {
    const s = sessionRef.current;
    if (s) s.userPaused = false;
    const a = audioRef.current;
    if (!a) return;
    // If the previous chunk has already ended (paused between chunks)
    // or no chunk is loaded yet, re-enter the playback driver at the
    // current playIdx — never advance.
    if (a.ended || !a.src) {
      playCurrentRef.current();
      return;
    }
    a.play().catch(() => {
      onErrorRef.current?.("Could not resume — tap Play to retry");
    });
  }, []);

  const speak = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      stop();
      setLastText(trimmed);
      setIsLoading(true);

      const ctrl = new AbortController();
      const session: PlaySession = {
        total: 0,
        blobs: [],
        blobPromises: [],
        resolvers: [],
        activeUrl: null,
        playIdx: 0,
        userPaused: false,
        aborted: false,
        ctrl,
      };
      sessionRef.current = session;

      const failSession = (msg: string) => {
        if (session.aborted) return;
        session.aborted = true;
        ctrl.abort();
        for (const r of session.resolvers) r.reject(new Error(msg));
        if (sessionRef.current === session) {
          setIsLoading(false);
          setIsPlaying(false);
          setIsPaused(false);
        }
        onErrorRef.current?.(msg);
      };

      // Awaits chunk[playIdx]'s blob and starts it on the audio
      // element. Idempotent: safe to call from the initial chunk-0
      // arrival, from onended after advancing playIdx, and from
      // resume() at the current playIdx.
      const playCurrent = async (): Promise<void> => {
        if (session.aborted || sessionRef.current !== session) return;
        const idx = session.playIdx;
        if (session.total > 0 && idx >= session.total) {
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        if (idx >= session.blobPromises.length) {
          // Meta is the first NDJSON line, so this race is brief.
          await new Promise((r) => setTimeout(r, 50));
          return playCurrent();
        }
        let blob: Blob;
        try {
          blob = await session.blobPromises[idx];
        } catch {
          return;
        }
        if (session.aborted || sessionRef.current !== session) return;
        if (session.userPaused) {
          setIsPlaying(false);
          setIsPaused(true);
          setIsLoading(false);
          return;
        }
        const newUrl = URL.createObjectURL(blob);
        const prevUrl = session.activeUrl;
        session.activeUrl = newUrl;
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

      playCurrentRef.current = () => {
        void playCurrent();
      };

      // The ONLY path that advances playIdx. Triggered by the audio
      // element's onended event when a chunk finishes naturally.
      onChunkEndedRef.current = () => {
        const s = sessionRef.current;
        if (!s || s !== session || s.aborted) {
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        s.playIdx += 1;
        if (s.total > 0 && s.playIdx >= s.total) {
          setIsPlaying(false);
          setIsPaused(false);
          return;
        }
        if (s.userPaused) {
          setIsPlaying(false);
          setIsPaused(true);
          return;
        }
        void playCurrent();
      };

      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Speakit-Client": "1",
            Accept: "application/x-ndjson",
          },
          body: JSON.stringify({ text: trimmed, voice }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          let errMsg = `TTS failed (${res.status})`;
          if (res.status === 503) {
            errMsg =
              "Premium voices unavailable — the OpenAI integration is not configured on this server.";
          } else if (res.status === 429) {
            errMsg = "Rate limit exceeded. Try again in a minute.";
          } else {
            try {
              const data = await res.json();
              if (data?.error) errMsg = String(data.error);
            } catch {
              // upstream did not return JSON
            }
          }
          failSession(errMsg);
          return;
        }
        if (!res.body) {
          failSession("Streaming TTS response had no body");
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let playbackKickedOff = false;

        const handleMessage = (msg: Record<string, unknown>) => {
          if (session.aborted) return;
          if (msg["type"] === "meta") {
            const total = Number(msg["total"]) || 0;
            session.total = total;
            session.blobs = new Array<Blob | null>(total).fill(null);
            session.blobPromises = new Array(total)
              .fill(null)
              .map(
                (_, i) =>
                  new Promise<Blob>((resolve, reject) => {
                    session.resolvers[i] = { resolve, reject };
                  }),
              );
            session.blobPromises.forEach((p) => {
              p.catch(() => {});
            });
          } else if (msg["type"] === "chunk") {
            const i = Number(msg["i"]);
            const audio = msg["audio"];
            if (
              !Number.isFinite(i) ||
              i < 0 ||
              i >= session.blobs.length ||
              typeof audio !== "string"
            ) {
              return;
            }
            const blob = base64ToBlob(audio, "audio/mpeg");
            session.blobs[i] = blob;
            session.resolvers[i]?.resolve(blob);
            if (!playbackKickedOff) {
              playbackKickedOff = true;
              void playCurrent();
            }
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
          } else if (msg["type"] === "error") {
            failSession(String(msg["message"] || "TTS upstream failed"));
          } else if (msg["type"] === "done") {
            if (session.total === 0) {
              failSession("TTS stream ended before any audio arrived");
            }
          }
        };

        while (!session.aborted) {
          const { done, value } = await reader.read();
          if (value) buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              try {
                handleMessage(JSON.parse(line));
              } catch {
                // skip malformed line
              }
            }
            nl = buf.indexOf("\n");
          }
          if (done) {
            const tail = buf.trim();
            if (tail) {
              try {
                handleMessage(JSON.parse(tail));
              } catch {
                // ignore
              }
            }
            break;
          }
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        const msg =
          err instanceof Error ? err.message : "Failed to fetch premium voice";
        failSession(msg);
      }
    },
    [voice, stop, ensureAudio],
  );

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
