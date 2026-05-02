import { useState, useEffect, useCallback, useRef } from "react";

export function useSpeech() {
  const [text, setText] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoice, setSelectedVoiceState] = useState<SpeechSynthesisVoice | null>(null);
  const [rate, setRateState] = useState(1);
  const [pitch, setPitchState] = useState(1);
  const [isSupported, setIsSupported] = useState(true);

  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  // Refs that always reflect the latest values so async callbacks (onvoiceschanged,
  // autoplay timeout) never read stale state from their initial closure.
  const selectedVoiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const rateRef = useRef(1);
  const pitchRef = useRef(1);
  const textRef = useRef("");

  const setVoice = useCallback((v: SpeechSynthesisVoice | null) => {
    selectedVoiceRef.current = v;
    setSelectedVoiceState(v);
  }, []);

  const setRate = useCallback((v: number) => {
    rateRef.current = v;
    setRateState(v);
  }, []);

  const setPitch = useCallback((v: number) => {
    pitchRef.current = v;
    setPitchState(v);
  }, []);

  const handleSetText = useCallback((v: string) => {
    textRef.current = v;
    setText(v);
  }, []);

  useEffect(() => {
    if (!("speechSynthesis" in window)) {
      setIsSupported(false);
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const textParam = params.get("text");
    const autoplayParam = params.get("autoplay") === "true";

    if (textParam) {
      handleSetText(textParam);
    }

    const loadVoices = () => {
      const availableVoices = window.speechSynthesis.getVoices();
      if (availableVoices.length === 0) return;
      setVoices(availableVoices);
      // Only set a default voice if the user has not manually chosen one yet.
      // Reading from the ref (not state) avoids the stale-closure problem where
      // a late-firing onvoiceschanged would always see selectedVoice === null.
      if (!selectedVoiceRef.current) {
        const defaultVoice =
          availableVoices.find(v => v.lang.startsWith("en") && v.default) ||
          availableVoices.find(v => v.lang.startsWith("en")) ||
          availableVoices[0];
        setVoice(defaultVoice);
      }
    };

    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    if (textParam && autoplayParam) {
      // Delay to let voices load; then honour the current rate/pitch/voice
      // settings rather than hard-coding defaults in a parallel code path.
      setTimeout(() => {
        const availableVoices = window.speechSynthesis.getVoices();
        const voice =
          selectedVoiceRef.current ||
          availableVoices.find(v => v.lang.startsWith("en") && v.default) ||
          availableVoices.find(v => v.lang.startsWith("en")) ||
          availableVoices[0];

        const utterance = new SpeechSynthesisUtterance(textParam);
        if (voice) utterance.voice = voice;
        utterance.rate = rateRef.current;
        utterance.pitch = pitchRef.current;

        utterance.onend = () => {
          setIsPlaying(false);
          setIsPaused(false);
        };
        utterance.onerror = (e) => {
          if (e.error !== "canceled") {
            setIsPlaying(false);
            setIsPaused(false);
          }
        };

        utteranceRef.current = utterance;
        window.speechSynthesis.speak(utterance);
        setIsPlaying(true);
      }, 500);
    }

    return () => {
      window.speechSynthesis.cancel();
    };
  }, []);

  const stop = useCallback(() => {
    window.speechSynthesis.cancel();
    setIsPlaying(false);
    setIsPaused(false);
  }, []);

  // speak() reads all values from refs so it never becomes stale regardless of
  // when or how often rate/pitch/voice/text state updates.
  const speak = useCallback(() => {
    const currentText = textRef.current;
    if (!currentText.trim()) return;

    stop();

    const utterance = new SpeechSynthesisUtterance(currentText);
    if (selectedVoiceRef.current) utterance.voice = selectedVoiceRef.current;
    utterance.rate = rateRef.current;
    utterance.pitch = pitchRef.current;

    utterance.onend = () => {
      setIsPlaying(false);
      setIsPaused(false);
    };
    utterance.onerror = (e) => {
      if (e.error !== "canceled") {
        setIsPlaying(false);
        setIsPaused(false);
      }
    };

    utteranceRef.current = utterance;
    window.speechSynthesis.speak(utterance);
    setIsPlaying(true);
    setIsPaused(false);
  }, [stop]);

  const pause = useCallback(() => {
    window.speechSynthesis.pause();
    setIsPaused(true);
    setIsPlaying(false);
  }, []);

  const resume = useCallback(() => {
    window.speechSynthesis.resume();
    setIsPaused(false);
    setIsPlaying(true);
  }, []);

  return {
    text,
    setText: handleSetText,
    isPlaying,
    isPaused,
    voices,
    selectedVoice,
    setVoice,
    rate,
    setRate,
    pitch,
    setPitch,
    speak,
    pause,
    resume,
    stop,
    isSupported,
  };
}
