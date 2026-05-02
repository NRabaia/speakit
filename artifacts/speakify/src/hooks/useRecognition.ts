import { useState, useCallback, useRef, useEffect } from "react";

type RecognitionStatus = "idle" | "listening" | "unsupported";

interface UseRecognitionOptions {
  onTranscript: (text: string, isFinal: boolean) => void;
  onFinalTranscript?: (text: string) => void;
  language?: string;
}

export function useRecognition({ onTranscript, onFinalTranscript, language = "en-US" }: UseRecognitionOptions) {
  const [status, setStatus] = useState<RecognitionStatus>(() => {
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    return SR ? "idle" : "unsupported";
  });

  const recognitionRef = useRef<any>(null);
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
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SR) return;

    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = langRef.current;

    recognition.onstart = () => setStatus("listening");

    recognition.onresult = (event: any) => {
      let interim = "";
      let final = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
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

    recognition.onerror = (e: any) => {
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
