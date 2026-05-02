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

  const start = useCallback(() => {
    const SR = getSpeechRecognitionCtor();
    if (!SR) return;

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
      if (e.error !== "aborted") {
        setStatus("idle");
      }
    };

    recognition.onend = () => {
      interimRef.current = "";
      setStatus("idle");
    };

    recognitionRef.current = recognition;
    recognition.start();
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    interimRef.current = "";
    setStatus("idle");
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
