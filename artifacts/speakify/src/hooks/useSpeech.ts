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

  const stop = useCallback(() => {
    window.speechSynthesis.cancel();
    setIsPlaying(false);
    setIsPaused(false);
  }, []);

  // Speak any text immediately, without modifying the main `text` state.
  // Used by webhook-response playback and the postMessage bridge.
  const speakText = useCallback((textToSpeak: string) => {
    if (!textToSpeak.trim() || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(textToSpeak);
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

  // postMessage bridge: parent windows can drive TTS via { type: 'speakit:speak', text }
  // If ?parentorigin=https://example.com is set, only accept messages from that origin.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const trustedOrigin = params.get("parentorigin");
    const onMessage = (e: MessageEvent) => {
      if (trustedOrigin && e.origin !== trustedOrigin) return;
      const data = e.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "speakit:speak" && typeof data.text === "string") {
        speakText(data.text);
      } else if (data.type === "speakit:stop") {
        stop();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [speakText, stop]);

  const speak = useCallback(() => {
    const currentText = textRef.current;
    if (!currentText.trim()) return;
    speakText(currentText);
  }, [speakText]);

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
    speakText,
    pause,
    resume,
    stop,
    isSupported,
  };
}
