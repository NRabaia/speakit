import { useState, useEffect, useCallback, useRef } from "react";

export function useSpeech() {
  const [text, setText] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoice, setSelectedVoice] = useState<SpeechSynthesisVoice | null>(null);
  const [rate, setRate] = useState(1);
  const [pitch, setPitch] = useState(1);
  const [isSupported, setIsSupported] = useState(true);

  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  // Initialization & reading query params
  useEffect(() => {
    if (!("speechSynthesis" in window)) {
      setIsSupported(false);
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const textParam = params.get("text");
    const autoplayParam = params.get("autoplay") === "true";

    if (textParam) {
      setText(textParam);
    }

    const loadVoices = () => {
      const availableVoices = window.speechSynthesis.getVoices();
      setVoices(availableVoices);
      if (availableVoices.length > 0 && !selectedVoice) {
        // Try to find a default English voice, or fallback to the first
        const defaultVoice = availableVoices.find(v => v.lang.startsWith("en") && v.default) 
          || availableVoices.find(v => v.lang.startsWith("en")) 
          || availableVoices[0];
        setSelectedVoice(defaultVoice);
      }
    };

    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    if (textParam && autoplayParam) {
      // Small delay to let voices load
      setTimeout(() => {
        const tempUtterance = new SpeechSynthesisUtterance(textParam);
        const availableVoices = window.speechSynthesis.getVoices();
        const v = availableVoices.find(v => v.lang.startsWith("en") && v.default) 
          || availableVoices.find(v => v.lang.startsWith("en")) 
          || availableVoices[0];
        if (v) tempUtterance.voice = v;
        window.speechSynthesis.speak(tempUtterance);
        setIsPlaying(true);
        
        tempUtterance.onend = () => {
          setIsPlaying(false);
          setIsPaused(false);
        };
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

  const speak = useCallback(() => {
    if (!text.trim()) return;
    
    stop();

    const utterance = new SpeechSynthesisUtterance(text);
    if (selectedVoice) utterance.voice = selectedVoice;
    utterance.rate = rate;
    utterance.pitch = pitch;

    utterance.onend = () => {
      setIsPlaying(false);
      setIsPaused(false);
    };

    utterance.onerror = (e) => {
      if (e.error !== 'canceled') {
        setIsPlaying(false);
        setIsPaused(false);
      }
    };

    utteranceRef.current = utterance;
    window.speechSynthesis.speak(utterance);
    setIsPlaying(true);
    setIsPaused(false);
  }, [text, selectedVoice, rate, pitch, stop]);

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
    setText,
    isPlaying,
    isPaused,
    voices,
    selectedVoice,
    setVoice: setSelectedVoice,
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
