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

// Premium TTS over a single NDJSON stream. The server orchestrates
// chunking + upstream synthesis so one playback = one /api/tts call
// (regardless of chunk count) and the per-IP rate limiter doesn't
// penalize long passages. The hook plays each chunk's MP3 sequentially
// via a single <audio> element and concatenates blobs into a single
// download URL once all chunks have arrived.

interface PlaySession {
  total: number;
  blobs: (Blob | null)[];
  // One promise per chunk, resolved as the chunk's blob arrives over
  // the NDJSON stream. The playback driver awaits these in index order.
  blobPromises: Promise<Blob>[];
  resolvers: Array<{
    resolve: (b: Blob) => void;
    reject: (e: Error) => void;
  }>;
  activeUrl: string | null;
  playIdx: number;
  aborted: boolean;
  ctrl: AbortController;
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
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

  // Forward declaration so the audio element's onended handler (set up
  // once in ensureAudio) can call into the latest playNext closure.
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
        // Natural end-of-chunk also fires pause; differentiate via
        // a.ended so user-initiated pauses can flip to the paused state
        // while end-of-chunk lets onended advance silently.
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
      try {
        s.ctrl.abort();
      } catch {
        // ignore
      }
      // Resolve any pending chunk promises with a rejection so awaiters
      // can bail out promptly.
      for (const r of s.resolvers) {
        try {
          r.reject(new Error("aborted"));
        } catch {
          // already settled
        }
      }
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
        aborted: false,
        ctrl,
      };
      sessionRef.current = session;

      const failSession = (msg: string) => {
        if (session.aborted) return;
        session.aborted = true;
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
        for (const r of session.resolvers) {
          try {
            r.reject(new Error(msg));
          } catch {
            // already settled
          }
        }
        if (sessionRef.current === session) {
          setIsLoading(false);
          setIsPlaying(false);
          setIsPaused(false);
        }
        onErrorRef.current?.(msg);
      };

      // Playback driver — awaits chunk[idx]'s blob, swaps it into the
      // audio element and plays. Re-entered from the audio element's
      // onended event for chunks 1..N.
      const playChunk = async (idx: number): Promise<void> => {
        if (session.aborted || sessionRef.current !== session) return;
        if (idx >= session.blobPromises.length) {
          // Stream may not have advertised this chunk yet; if the stream
          // ended (total set) and idx >= total, we're done.
          if (session.total > 0 && idx >= session.total) {
            setIsPlaying(false);
            setIsPaused(false);
            return;
          }
          // Otherwise wait briefly for meta/chunks to arrive. This path
          // should be rare because meta is the first message.
          await new Promise((r) => setTimeout(r, 50));
          return playChunk(idx);
        }
        let blob: Blob;
        try {
          blob = await session.blobPromises[idx];
        } catch {
          return;
        }
        if (session.aborted || sessionRef.current !== session) return;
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

      playNextRef.current = () => {
        const s = sessionRef.current;
        if (!s || s !== session) {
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
        void playChunk(s.playIdx);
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
              // ignore
            }
          }
          failSession(errMsg);
          return;
        }
        if (!res.body) {
          failSession("Streaming TTS response had no body");
          return;
        }

        // Drain the NDJSON stream. Kick off chunk-0 playback as soon as
        // its message arrives so audio starts within ~1s of the first
        // upstream completion.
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
              void playChunk(0);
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
            // Server signaled completion. If somehow we never got any
            // chunks, surface an error.
            if (session.total === 0) {
              failSession("TTS stream ended before any audio arrived");
            }
          }
        };

        while (true) {
          if (session.aborted) break;
          const { done, value } = await reader.read();
          if (value) buf += decoder.decode(value, { stream: true });
          if (done) {
            buf += decoder.decode();
            break;
          }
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
        }
        const tail = buf.trim();
        if (tail) {
          try {
            handleMessage(JSON.parse(tail));
          } catch {
            // ignore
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

  // Cleanup on unmount: abort the in-flight stream and revoke any URLs.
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
