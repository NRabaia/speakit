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

// Premium text-to-speech: fetches MP3 bytes from /api/tts, plays via an
// <audio> element, and exposes a Blob URL for download. Speed is applied
// client-side via audio.playbackRate so we don't re-render on the server.
export function useAiSpeech({ voice, rate, onError }: UseAiSpeechOptions) {
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string>("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Lazy create the <audio> element and wire lifecycle events once.
  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const a = new Audio();
      a.preload = "auto";
      a.onplay = () => {
        setIsPlaying(true);
        setIsPaused(false);
      };
      a.onpause = () => {
        // pause fires both for manual pause and end — disambiguate via .ended
        if (a.ended) {
          setIsPlaying(false);
          setIsPaused(false);
        } else {
          setIsPlaying(false);
          setIsPaused(true);
        }
      };
      a.onended = () => {
        setIsPlaying(false);
        setIsPaused(false);
      };
      a.onerror = () => {
        setIsPlaying(false);
        setIsPaused(false);
        onError?.("Audio playback failed");
      };
      audioRef.current = a;
    }
    return audioRef.current;
  }, [onError]);

  // Keep playbackRate in sync with the speed slider.
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, [rate]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsLoading(false);
  }, []);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const resume = useCallback(() => {
    audioRef.current?.play().catch(() => {
      onError?.("Could not resume — tap Play to retry");
    });
  }, [onError]);

  const speak = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      stop();
      setIsLoading(true);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Speakit-Client": "1",
          },
          body: JSON.stringify({ text: trimmed, voice }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          let errMsg = `TTS failed (${res.status})`;
          if (res.status === 503) {
            errMsg =
              "Premium voices unavailable — the OpenAI integration is not configured on this server.";
          } else {
            try {
              const data = await res.json();
              if (data?.error) errMsg = String(data.error);
            } catch {}
          }
          onError?.(errMsg);
          setIsLoading(false);
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        // Revoke any previous URL before swapping in the new one — playback
        // and download both reference the same Blob URL.
        setAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
        setLastText(trimmed);
        const audio = ensureAudio();
        audio.src = url;
        audio.playbackRate = rate;
        setIsLoading(false);
        await audio.play();
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setIsLoading(false);
        const msg =
          err instanceof Error ? err.message : "Failed to fetch premium voice";
        onError?.(msg);
      }
    },
    [voice, rate, stop, ensureAudio, onError],
  );

  // Cleanup on unmount: revoke any blob URL and abort in-flight requests.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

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
