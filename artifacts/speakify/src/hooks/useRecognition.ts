import { useState, useCallback, useRef, useEffect } from "react";

type RecognitionStatus = "idle" | "listening" | "unsupported";

interface UseRecognitionOptions {
  onTranscript: (text: string, isFinal: boolean) => void;
  // startMs/endMs are absolute performance.now() values bracketing the
  // current recognition chunk — startMs is captured on the first interim
  // result of the chunk (or the start of the session for the first one)
  // so subtitle cues line up with when the user actually started speaking,
  // not when the recognizer happened to finalize.
  onFinalTranscript?: (text: string, startMs: number, endMs: number) => void;
  language?: string;
}

// Minimal local typings for the Web Speech API (not in lib.dom by default).
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
}

function getSpeechRecognitionCtor(): SpeechRecognitionConstructorLike | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useRecognition({ onTranscript, onFinalTranscript, language = "en-US" }: UseRecognitionOptions) {
  const [status, setStatus] = useState<RecognitionStatus>(() =>
    getSpeechRecognitionCtor() ? "idle" : "unsupported",
  );

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const interimRef = useRef("");
  const wantListeningRef = useRef(false);
  const restartTimerRef = useRef<number | null>(null);
  // Absolute performance.now() captured on the first observation (interim or
  // final) of the current recognition chunk. Reset to null after each
  // finalization so the next chunk gets a fresh start time.
  const chunkStartMsRef = useRef<number | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  const onFinalRef = useRef(onFinalTranscript);
  const langRef = useRef(language);
  useEffect(() => { onTranscriptRef.current = onTranscript; }, [onTranscript]);
  useEffect(() => { onFinalRef.current = onFinalTranscript; }, [onFinalTranscript]);
  useEffect(() => {
    langRef.current = language;
    if (recognitionRef.current) {
      recognitionRef.current.lang = language;
    }
  }, [language]);

  const spawn = useCallback((): SpeechRecognitionLike | null => {
    const SR = getSpeechRecognitionCtor();
    if (!SR) return null;

    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = langRef.current;

    recognition.onstart = () => setStatus("listening");

    recognition.onresult = (event) => {
      let interim = "";
      let final = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0].transcript;
        if (result.isFinal) {
          final += transcript;
        } else {
          interim += transcript;
        }
      }
      // Stamp the chunk's start time on the first observation we get for it
      // (interim or final). For utterances that finalize without ever
      // producing an interim, this still gives us a reasonable upper bound
      // on when the user started speaking.
      if (chunkStartMsRef.current == null && (interim || final)) {
        chunkStartMsRef.current = performance.now();
      }
      if (final) {
        const startMs = chunkStartMsRef.current ?? performance.now();
        const endMs = performance.now();
        chunkStartMsRef.current = null;
        interimRef.current = "";
        onTranscriptRef.current(final, true);
        onFinalRef.current?.(final, startMs, endMs);
      } else {
        interimRef.current = interim;
        onTranscriptRef.current(interim, false);
      }
    };

    recognition.onerror = (e) => {
      // "no-speech", "audio-capture", "network" can fire mid-session in Chrome.
      // Don't surface these as a stop — onend will follow and we'll restart.
      // Only "not-allowed" (denied mic permission) and "service-not-allowed"
      // are terminal: stop wanting to listen.
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        wantListeningRef.current = false;
        setStatus("idle");
      }
    };

    recognition.onend = () => {
      interimRef.current = "";
      // Chrome's Web Speech API auto-stops after a few seconds of silence
      // even with continuous=true. If the user still wants to dictate,
      // re-arm a fresh recognizer.
      if (wantListeningRef.current) {
        if (restartTimerRef.current !== null) {
          window.clearTimeout(restartTimerRef.current);
        }
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          if (!wantListeningRef.current) return;
          const next = spawn();
          if (next) {
            recognitionRef.current = next;
            try {
              next.start();
            } catch {
              wantListeningRef.current = false;
              setStatus("idle");
            }
          }
        }, 250);
      } else {
        setStatus("idle");
      }
    };

    return recognition;
  }, []);

  const start = useCallback(() => {
    if (wantListeningRef.current) return;
    const recognition = spawn();
    if (!recognition) return;
    wantListeningRef.current = true;
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      wantListeningRef.current = false;
      setStatus("idle");
    }
  }, [spawn]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
    interimRef.current = "";
    chunkStartMsRef.current = null;
    setStatus("idle");
  }, []);

  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      if (restartTimerRef.current !== null) {
        window.clearTimeout(restartTimerRef.current);
      }
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggle = useCallback(() => {
    if (status === "listening") {
      stop();
    } else {
      start();
    }
  }, [status, start, stop]);

  return { status, toggle, start, stop };
}
