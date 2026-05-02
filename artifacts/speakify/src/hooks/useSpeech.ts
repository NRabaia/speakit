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
  // -1 means "no active highlight". Updated on every word-boundary event.
  const [currentCharIndex, setCurrentCharIndex] = useState(-1);
  const [spokenText, setSpokenText] = useState("");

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
    setCurrentCharIndex(-1);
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
      setCurrentCharIndex(-1);
    };
    utterance.onerror = (e) => {
      if (e.error !== "canceled") {
        setIsPlaying(false);
        setIsPaused(false);
        setCurrentCharIndex(-1);
      }
    };
    // Word-boundary event fires per word in browsers that support it
    // (Chrome, Edge, Safari). Firefox sometimes omits it — UI degrades
    // gracefully because currentCharIndex stays at -1 (no highlight).
    utterance.onboundary = (e) => {
      if (!e.name || e.name === "word") {
        setCurrentCharIndex(e.charIndex);
      }
    };

    setSpokenText(textToSpeak);
    setCurrentCharIndex(-1);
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
    // If ?url= is present, Reader Mode owns the text — skip ?text= so the
    // article body wins (Home.tsx handles the URL fetch + autoplay).
    const hasUrlParam = !!params.get("url");

    if (textParam && !hasUrlParam) {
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

    if (textParam && autoplayParam && !hasUrlParam) {
      // Defer so voices have a chance to load, then route through speakText
      // for boundary-event highlighting parity with manual playback.
      setTimeout(() => speakText(textParam), 500);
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
    currentCharIndex,
    spokenText,
  };
}
