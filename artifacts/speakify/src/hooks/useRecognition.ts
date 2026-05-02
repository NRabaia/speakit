import { useState, useCallback, useRef } from "react";

type RecognitionStatus = "idle" | "listening" | "unsupported";

interface UseRecognitionOptions {
  onTranscript: (text: string, isFinal: boolean) => void;
}

export function useRecognition({ onTranscript }: UseRecognitionOptions) {
  const [status, setStatus] = useState<RecognitionStatus>(() => {
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    return SR ? "idle" : "unsupported";
  });

  const recognitionRef = useRef<any>(null);
  const interimRef = useRef("");

  const start = useCallback(() => {
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SR) return;

    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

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
        onTranscript(final, true);
      } else {
        interimRef.current = interim;
        onTranscript(interim, false);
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
  }, [onTranscript]);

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

  return { status, toggle, stop };
}
