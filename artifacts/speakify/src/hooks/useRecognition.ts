import { useState, useCallback, useRef, useEffect } from "react";

type RecognitionStatus = "idle" | "listening" | "unsupported";

interface UseRecognitionOptions {
  onTranscript: (text: string, isFinal: boolean) => void;
  onFinalTranscript?: (text: string) => void;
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
      if (final) {
        interimRef.current = "";
        onTranscriptRef.current(final, true);
        onFinalRef.current?.(final);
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
