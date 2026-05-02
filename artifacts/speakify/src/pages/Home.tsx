import { useState, useEffect, useRef, useCallback } from "react";
import { Link, useLocation } from "wouter";
import { useSpeech } from "@/hooks/useSpeech";
import { useRecognition } from "@/hooks/useRecognition";
import { useAiSpeech, AI_VOICES, type AiVoice } from "@/hooks/useAiSpeech";
import { useAiRecognition } from "@/hooks/useAiRecognition";
import { useHistory } from "@/hooks/useHistory";
import { HistoryPanel } from "@/components/HistoryPanel";
import { ReadingHighlighter } from "@/components/ReadingHighlighter";
import { ReaderMode } from "@/components/ReaderMode";
import { VoiceAssistant } from "@/components/VoiceAssistant";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useTheme } from "@/components/ThemeProvider";
import {
  Play, Pause, Square, Moon, Sun, LinkIcon, AlertCircle,
  Mic, MicOff, Copy, Check, Webhook, Zap, ChevronDown,
  Languages, Trash2, Download, Send, Volume2, Keyboard,
  Sparkles, Loader2, MessageSquare,
} from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const STT_LANGUAGES = [
  { code: "en-US", name: "English (US)" },
  { code: "en-GB", name: "English (UK)" },
  { code: "es-ES", name: "Spanish (Spain)" },
  { code: "es-MX", name: "Spanish (Mexico)" },
  { code: "fr-FR", name: "French" },
  { code: "de-DE", name: "German" },
  { code: "it-IT", name: "Italian" },
  { code: "pt-BR", name: "Portuguese (Brazil)" },
  { code: "ru-RU", name: "Russian" },
  { code: "ja-JP", name: "Japanese" },
  { code: "ko-KR", name: "Korean" },
  { code: "zh-CN", name: "Chinese (Simplified)" },
  { code: "zh-TW", name: "Chinese (Traditional)" },
  { code: "hi-IN", name: "Hindi" },
  { code: "ar-SA", name: "Arabic" },
  { code: "nl-NL", name: "Dutch" },
  { code: "pl-PL", name: "Polish" },
  { code: "tr-TR", name: "Turkish" },
];

const STORAGE_KEY = "speakit:settings:v1";
type StoredSettings = {
  webhookUrl?: string;
  autoCopy?: boolean;
  speakResponse?: boolean;
  language?: string;
  rate?: number;
  pitch?: number;
  voiceName?: string;
  aiVoice?: boolean;
  aiVoiceName?: AiVoice;
  aiDictation?: boolean;
};

function readStored(): StoredSettings {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function CodeBlock({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative group">
      <pre className="block p-4 rounded-xl bg-muted text-sm break-all font-mono whitespace-pre-wrap leading-relaxed pr-10">
        {children}
      </pre>
      <button
        onClick={() => {
          navigator.clipboard.writeText(children);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        }}
        className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-md hover:bg-background"
        title="Copy"
      >
        {copied ? <Check className="w-3.5 h-3.5 text-primary" /> : <Copy className="w-3.5 h-3.5 text-muted-foreground" />}
      </button>
    </div>
  );
}

// Try to extract speakable text from a webhook response.
// Accepts: plain text, { text }, { response }, { message }, { content }, { reply },
// or OpenAI/Anthropic-shaped { choices: [{message:{content}}] } / { content: [{text}] }
function getStringField(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  return typeof v === "string" ? v : null;
}

function extractSpeakableText(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
      if (!parsed || typeof parsed !== "object") return null;
      const obj = parsed as Record<string, unknown>;
      for (const key of ["text", "response", "message", "reply", "content", "output"] as const) {
        const direct = getStringField(obj, key);
        if (direct) return direct;
      }
      // OpenAI-style chat completion
      const choices = obj["choices"];
      if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
        const msg = (choices[0] as Record<string, unknown>)["message"];
        if (msg && typeof msg === "object") {
          const c = (msg as Record<string, unknown>)["content"];
          if (typeof c === "string") return c;
        }
      }
      // Anthropic-style content array
      const content = obj["content"];
      if (Array.isArray(content)) {
        const joined = content
          .map((p) => {
            if (typeof p === "string") return p;
            if (p && typeof p === "object") {
              const t = (p as Record<string, unknown>)["text"];
              return typeof t === "string" ? t : "";
            }
            return "";
          })
          .join(" ")
          .trim();
        if (joined) return joined;
      }
      return null;
    } catch {
      // fall through to plain text
    }
  }
  return trimmed;
}

export default function Home() {
  const stored = readStored();
  const [, navigate] = useLocation();

  const {
    text, setText, isPlaying, isPaused,
    voices, selectedVoice, setVoice,
    rate, setRate, pitch, setPitch,
    speak, speakText, pause, resume, stop, isSupported,
    currentCharIndex, spokenText,
  } = useSpeech();

  const { theme, setTheme } = useTheme();
  const { history, addToHistory, clearHistory, removeItem } = useHistory();
  const [origin, setOrigin] = useState("");

  // STT state
  const confirmedTextRef = useRef(text);
  const [interimText, setInterimText] = useState("");

  // Timestamped transcript segments captured from STT — used for SRT/VTT export.
  // Each segment is one finalized recognition chunk with start/end ms relative
  // to the dictation session start. Empty until the user dictates.
  const [transcriptSegments, setTranscriptSegments] = useState<
    Array<{ text: string; startMs: number; endMs: number }>
  >([]);
  const sessionStartMsRef = useRef<number | null>(null);
  const lastSegmentEndMsRef = useRef<number>(0);

  // Persisted integration settings (initialized from localStorage)
  const [autoCopy, setAutoCopy] = useState(stored.autoCopy ?? false);
  const [speakResponse, setSpeakResponse] = useState(stored.speakResponse ?? false);
  const [language, setLanguage] = useState(stored.language ?? "en-US");
  const [webhookUrl, setWebhookUrl] = useState(stored.webhookUrl ?? "");

  // Premium AI toggles & voice
  const [aiVoice, setAiVoice] = useState<boolean>(stored.aiVoice ?? false);
  const [aiVoiceName, setAiVoiceName] = useState<AiVoice>(
    stored.aiVoiceName ?? "alloy",
  );
  const [aiDictation, setAiDictation] = useState<boolean>(
    stored.aiDictation ?? false,
  );
  // Whether the OpenAI integration is provisioned on the server. `null` while
  // we're still asking; once known it gates the CTA banner shown when a
  // premium toggle is on but the integration isn't configured.
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/openai/status")
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d: { enabled?: boolean }) => {
        if (!cancelled) setAiAvailable(!!d.enabled);
      })
      .catch(() => {
        if (!cancelled) setAiAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [webhookStatus, setWebhookStatus] = useState<"idle" | "sending" | "ok" | "err">("idle");
  const [webhookErrMsg, setWebhookErrMsg] = useState("");
  const [transcriptCopied, setTranscriptCopied] = useState(false);
  const [toast, setToast] = useState<{ kind: "info" | "err"; msg: string } | null>(null);
  const showToast = useCallback((kind: "info" | "err", msg: string) => {
    setToast({ kind, msg });
    setTimeout(() => setToast(null), 2800);
  }, []);
  const trustedParentOrigin = useRef<string | null>(null);

  // Reader Mode exposes its URL fetcher so we can auto-load `?url=` on mount.
  const readerFetchUrlRef = useRef<((url: string) => Promise<string | null>) | null>(null);
  const registerReaderFetchUrl = useCallback(
    (fn: (url: string) => Promise<string | null>) => {
      readerFetchUrlRef.current = fn;
    },
    [],
  );

  // URL params on mount
  useEffect(() => {
    setOrigin(window.location.origin);
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "chat") {
      navigate("/chat");
      return;
    }
    const webhookParam = params.get("webhook");
    if (webhookParam) setWebhookUrl(decodeURIComponent(webhookParam));
    const langParam = params.get("lang");
    if (langParam) setLanguage(langParam);
    if (params.get("speakresponse") === "true") setSpeakResponse(true);
    trustedParentOrigin.current = params.get("parentorigin");

    // ?url=… auto-loads via Reader Mode and (when ?autoplay=true) starts TTS.
    // URL wins over ?text= when both are present.
    const urlParam = params.get("url");
    if (urlParam) {
      const autoplay = params.get("autoplay") === "true";
      // Defer one tick so ReaderMode mounts and registers its fetcher.
      const timer = setInterval(() => {
        if (readerFetchUrlRef.current) {
          clearInterval(timer);
          readerFetchUrlRef.current(urlParam).then((loaded) => {
            if (loaded && autoplay) {
              setTimeout(() => speakText(loaded), 400);
            }
          });
        }
      }, 50);
      // Stop polling after 5s no matter what
      setTimeout(() => clearInterval(timer), 5000);
    }
  }, [speakText, navigate]);

  // Persist settings whenever they change
  useEffect(() => {
    const s: StoredSettings = {
      webhookUrl, autoCopy, speakResponse, language,
      rate, pitch, voiceName: selectedVoice?.name,
      aiVoice, aiVoiceName, aiDictation,
    };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch {}
  }, [webhookUrl, autoCopy, speakResponse, language, rate, pitch, selectedVoice,
      aiVoice, aiVoiceName, aiDictation]);

  // Restore voice/rate/pitch once voices have loaded
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || voices.length === 0) return;
    restoredRef.current = true;
    const s = readStored();
    if (s.rate != null) setRate(s.rate);
    if (s.pitch != null) setPitch(s.pitch);
    if (s.voiceName) {
      const v = voices.find((vv) => vv.name === s.voiceName);
      if (v) setVoice(v);
    }
  }, [voices, setRate, setPitch, setVoice]);

  // Premium TTS hook (only used when aiVoice is on)
  const aiSpeech = useAiSpeech({
    voice: aiVoiceName,
    rate,
    onError: (msg) => showToast("err", msg),
  });

  const handleSpeak = useCallback(() => {
    addToHistory(text);
    if (aiVoice) {
      aiSpeech.speak(text);
    } else {
      speak();
    }
  }, [addToHistory, speak, text, aiVoice, aiSpeech]);

  const handlePause = useCallback(() => {
    if (aiVoice) aiSpeech.pause();
    else pause();
  }, [aiVoice, aiSpeech, pause]);

  const handleResume = useCallback(() => {
    if (aiVoice) aiSpeech.resume();
    else resume();
  }, [aiVoice, aiSpeech, resume]);

  const handleStop = useCallback(() => {
    if (aiVoice) aiSpeech.stop();
    else stop();
  }, [aiVoice, aiSpeech, stop]);

  // Stop the *other* engine if a user flips the toggle mid-playback so we
  // never have both speaking at once.
  useEffect(() => {
    if (aiVoice) stop();
    else aiSpeech.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiVoice]);

  const handleDownloadMp3 = useCallback(() => {
    if (!aiSpeech.audioUrl) return;
    const a = document.createElement("a");
    a.href = aiSpeech.audioUrl;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.download = `speakit-${aiVoiceName}-${stamp}.mp3`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [aiSpeech.audioUrl, aiVoiceName]);

  // Unified play/pause/stop state used by the controls — driven by whichever
  // engine is currently active.
  const playStateIsPlaying = aiVoice ? aiSpeech.isPlaying : isPlaying;
  const playStateIsPaused = aiVoice ? aiSpeech.isPaused : isPaused;
  const playStateIsLoading = aiVoice && aiSpeech.isLoading;

  // Keyboard shortcuts: Space toggles play/pause, Escape stops.
  // Ignored when typing in inputs, textareas, or contenteditable elements.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable;
      if (isEditable) return;

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (playStateIsPlaying) {
          handlePause();
        } else if (playStateIsPaused) {
          handleResume();
        } else if (text.trim()) {
          handleSpeak();
        }
      } else if (e.key === "Escape") {
        if (playStateIsPlaying || playStateIsPaused) {
          e.preventDefault();
          handleStop();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playStateIsPlaying, playStateIsPaused, text, handleSpeak, handlePause, handleResume, handleStop]);

  const handleSelectHistory = useCallback(
    (selected: string) => {
      confirmedTextRef.current = selected;
      setText(selected);
      setInterimText("");
    },
    [setText],
  );

  // Keep confirmedTextRef in sync with manual edits
  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      confirmedTextRef.current = e.target.value;
      setText(e.target.value);
      setInterimText("");
    },
    [setText],
  );

  // Centralized webhook POST. Used by auto-fire on transcript, manual button, and test.
  const fireWebhook = useCallback(
    async (payload: { text: string; chunk: string }) => {
      const url = webhookUrl.trim();
      if (!url) return;
      setWebhookStatus("sending");
      setWebhookErrMsg("");
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, timestamp: new Date().toISOString() }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        setWebhookStatus("ok");
        setTimeout(() => setWebhookStatus("idle"), 2200);

        // If user wants the response spoken, try to parse and speak
        if (speakResponse) {
          const body = await res.text();
          const speakable = extractSpeakableText(body);
          if (speakable) {
            speakText(speakable);
          }
        }
      } catch (e: unknown) {
        setWebhookStatus("err");
        const msg = e instanceof Error ? e.message : "Request failed (CORS?)";
        setWebhookErrMsg(msg);
        setTimeout(() => setWebhookStatus("idle"), 4000);
      }
    },
    [webhookUrl, speakResponse, speakText],
  );

  // On every finalized STT chunk: auto-copy + auto-fire webhook + emit postMessage
  const handleFinalTranscript = useCallback(
    (chunk: string) => {
      const fullText = confirmedTextRef.current;

      // Record timestamped segment for subtitle export.
      // Session start is set when dictation begins (see toggleMic effect).
      if (sessionStartMsRef.current != null) {
        const now = performance.now();
        const startMs = lastSegmentEndMsRef.current;
        const endMs = Math.max(startMs + 100, now - sessionStartMsRef.current);
        lastSegmentEndMsRef.current = endMs;
        setTranscriptSegments((prev) => [
          ...prev,
          { text: chunk.trim(), startMs, endMs },
        ]);
      }

      if (autoCopy) {
        navigator.clipboard.writeText(fullText).catch(() =>
          showToast("err", "Auto-copy failed — clipboard access denied"),
        );
      }

      if (webhookUrl.trim()) {
        fireWebhook({ text: fullText, chunk });
      }

      // Notify parent windows (postMessage bridge).
      // Use the trusted origin if specified via ?parentorigin=, else "*" for embed-friendliness.
      const target = trustedParentOrigin.current || "*";
      const payload = { type: "speakit:transcript", text: fullText, chunk, timestamp: new Date().toISOString() };
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(payload, target);
        }
        if (window.opener) {
          window.opener.postMessage(payload, target);
        }
      } catch {}
    },
    [autoCopy, webhookUrl, fireWebhook, showToast],
  );

  const handleTranscript = useCallback(
    (transcript: string, isFinal: boolean) => {
      if (isFinal) {
        const sep = confirmedTextRef.current && !confirmedTextRef.current.endsWith(" ") ? " " : "";
        const next = confirmedTextRef.current + sep + transcript;
        confirmedTextRef.current = next;
        setText(next);
        setInterimText("");
      } else {
        setInterimText(transcript);
      }
    },
    [setText],
  );

  const { status: recStatus, toggle: toggleMicFree, start: startMicFree, stop: stopMicFree } = useRecognition({
    onTranscript: handleTranscript,
    onFinalTranscript: handleFinalTranscript,
    language,
  });

  // Premium dictation only emits final transcripts (Whisper has no interim
  // results) — feed them through the same chunk handler so auto-copy /
  // webhook firing / postMessage all keep working.
  const handleAiFinal = useCallback(
    (chunk: string) => {
      handleTranscript(chunk, true);
      handleFinalTranscript(chunk);
    },
    [handleTranscript, handleFinalTranscript],
  );

  const aiRec = useAiRecognition({
    onFinalTranscript: handleAiFinal,
    language,
    onError: (msg) => showToast("err", msg),
  });

  // Pick which engine drives the mic. Free engine is used unless the user
  // has explicitly opted into premium dictation AND the browser supports
  // MediaRecorder.
  const usePremiumMic = aiDictation && aiRec.status !== "unsupported";
  const recStatusActive = usePremiumMic ? aiRec.status : recStatus;
  const isListening = recStatusActive === "listening";
  // Mic is "unsupported" only when *both* engines are unavailable. Premium
  // mode covers Firefox/Safari, so as long as MediaRecorder works the UI
  // should show the dictate button.
  const micUnsupported =
    recStatus === "unsupported" && aiRec.status === "unsupported";

  const toggleMic = useCallback(() => {
    if (usePremiumMic) aiRec.toggle();
    else toggleMicFree();
  }, [usePremiumMic, aiRec, toggleMicFree]);

  const startMic = useCallback(() => {
    if (usePremiumMic) aiRec.start();
    else startMicFree();
  }, [usePremiumMic, aiRec, startMicFree]);

  // Stop the *other* engine when the user flips the dictation toggle so we
  // never have two recorders contending for the mic.
  useEffect(() => {
    if (usePremiumMic) stopMicFree();
    else aiRec.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usePremiumMic]);

  // Start the subtitle-timing session when dictation begins; freeze on stop.
  useEffect(() => {
    if (isListening && sessionStartMsRef.current == null) {
      sessionStartMsRef.current = performance.now();
      lastSegmentEndMsRef.current = 0;
    }
  }, [isListening]);

  // ?autorecord=true
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("autorecord") === "true" && recStatus === "idle") {
      setTimeout(() => startMic(), 300);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCopyTranscript = () => {
    navigator.clipboard.writeText(text)
      .then(() => {
        setTranscriptCopied(true);
        setTimeout(() => setTranscriptCopied(false), 1800);
      })
      .catch(() => showToast("err", "Copy failed — clipboard access denied"));
  };

  const handleClearText = () => {
    confirmedTextRef.current = "";
    setText("");
    setInterimText("");
    setTranscriptSegments([]);
    sessionStartMsRef.current = null;
    lastSegmentEndMsRef.current = 0;
  };

  const handleReaderLoad = useCallback(
    (loaded: string, source?: string) => {
      confirmedTextRef.current = loaded;
      setText(loaded);
      setInterimText("");
      if (source) showToast("info", `Loaded "${source}"`);
    },
    [setText, showToast],
  );

  // Format ms → "HH:MM:SS,mmm" for SRT or "HH:MM:SS.mmm" for VTT
  const formatTimestamp = (ms: number, sep: "," | ".") => {
    const totalSec = Math.floor(ms / 1000);
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    const ss = String(totalSec % 60).padStart(2, "0");
    const mmm = String(Math.floor(ms % 1000)).padStart(3, "0");
    return `${hh}:${mm}:${ss}${sep}${mmm}`;
  };

  const buildSrt = () =>
    transcriptSegments
      .map(
        (seg, i) =>
          `${i + 1}\n${formatTimestamp(seg.startMs, ",")} --> ${formatTimestamp(
            seg.endMs,
            ",",
          )}\n${seg.text}\n`,
      )
      .join("\n");

  const buildVtt = () =>
    "WEBVTT\n\n" +
    transcriptSegments
      .map(
        (seg) =>
          `${formatTimestamp(seg.startMs, ".")} --> ${formatTimestamp(
            seg.endMs,
            ".",
          )}\n${seg.text}\n`,
      )
      .join("\n");

  const downloadBlob = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportSrt = () =>
    downloadBlob(buildSrt(), "speakit-transcript.srt", "application/x-subrip");
  const handleExportVtt = () =>
    downloadBlob(buildVtt(), "speakit-transcript.vtt", "text/vtt");

  const handleDownloadText = () => {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.download = `speakit-transcript-${stamp}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSendToWebhook = () => {
    fireWebhook({ text, chunk: text });
  };

  const handleTestWebhook = () => {
    fireWebhook({ text: "This is a test from SpeakIt.", chunk: "This is a test from SpeakIt." });
  };

  const handleCopyTtsLink = () => {
    const url = new URL(window.location.origin);
    if (text) {
      url.searchParams.set("text", text);
      url.searchParams.set("autoplay", "true");
    }
    navigator.clipboard.writeText(url.toString());
  };

  const sttShareUrl = `${origin}/?autorecord=true${language !== "en-US" ? `&lang=${language}` : ""}${webhookUrl ? `&webhook=${encodeURIComponent(webhookUrl)}` : ""}${speakResponse ? `&speakresponse=true` : ""}`;

  if (!isSupported) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <div className="max-w-md text-center space-y-4">
          <AlertCircle className="w-12 h-12 text-destructive mx-auto" />
          <h1 className="text-2xl font-semibold">Browser Not Supported</h1>
          <p className="text-muted-foreground">
            Your browser does not support the Web Speech API. Please try Chrome, Edge, or Safari.
          </p>
        </div>
      </div>
    );
  }

  const displayText = isListening && interimText
    ? text + (text && !text.endsWith(" ") ? " " : "") + interimText
    : text;
  const wordCount = displayText.trim() ? displayText.trim().split(/\s+/).length : 0;
  const readingTime = Math.ceil(wordCount / 130);

  return (
    <div className="min-h-screen bg-background text-foreground selection:bg-primary/20 transition-colors duration-300">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed top-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 text-xs font-mono px-4 py-2 rounded-full shadow-lg transition-all ${
            toast.kind === "err"
              ? "bg-destructive text-destructive-foreground"
              : "bg-primary text-primary-foreground"
          }`}
          data-testid="toast"
        >
          {toast.msg}
        </div>
      )}

      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-8 pb-24">

        {/* Header */}
        <header className="flex items-center justify-between pt-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-primary">SpeakIt</h1>
            <p className="text-muted-foreground mt-1 font-mono text-sm tracking-wide">
              Free browser text-to-speech &amp; speech-to-text
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/chat">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 rounded-full"
                data-testid="button-chat-mode"
              >
                <MessageSquare className="w-4 h-4" />
                <span className="hidden sm:inline">Chat mode</span>
              </Button>
            </Link>
            {(aiVoice || (aiDictation && aiRec.status !== "unsupported")) && (
              <div
                className="hidden sm:flex items-center gap-1.5 text-xs font-mono px-3 py-1.5 rounded-full bg-primary/10 text-primary"
                data-testid="badge-ai-active"
              >
                <Sparkles className="w-3 h-3" />
                <span>
                  {aiVoice && aiDictation
                    ? "AI voice + dictation"
                    : aiVoice
                    ? "AI voice"
                    : "AI dictation"}
                </span>
              </div>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="rounded-full"
              data-testid="button-theme-toggle"
            >
              {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </Button>
          </div>
        </header>

        {/* CTA shown when a premium toggle is on but the OpenAI integration
            is not provisioned on the server. */}
        {(aiVoice || aiDictation) && aiAvailable === false && (
          <div
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm flex items-start gap-3"
            data-testid="banner-ai-missing"
          >
            <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
            <div className="space-y-1.5 flex-1 min-w-0">
              <p className="font-semibold">
                Premium AI is enabled, but the OpenAI integration isn't set up on this server.
              </p>
              <p className="text-muted-foreground">
                Add the OpenAI integration in the Replit sidebar (Tools → Integrations → OpenAI), then refresh this page. Until then, premium Play and high-accuracy dictation will fail.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAiVoice(false);
                setAiDictation(false);
              }}
              data-testid="button-disable-premium"
            >
              Use free
            </Button>
          </div>
        )}

        <ReaderMode
          onLoad={handleReaderLoad}
          onError={(msg) => showToast("err", msg)}
          registerFetchUrl={registerReaderFetchUrl}
          aiUpgradeAnchorId="ai-upgrade-anchor"
        />

        {/* Text Area */}
        <div className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Text</span>
            <div className="flex items-center gap-2 flex-wrap">
              {/* Language selector */}
              {!micUnsupported && (
                <Select value={language} onValueChange={setLanguage}>
                  <SelectTrigger className="h-8 px-3 rounded-full bg-background text-xs gap-1.5 w-auto" data-testid="select-language">
                    <Languages className="w-3.5 h-3.5 text-muted-foreground" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STT_LANGUAGES.map((l) => (
                      <SelectItem key={l.code} value={l.code}>{l.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {/* High-accuracy dictation toggle */}
              {!micUnsupported && aiRec.status !== "unsupported" && (
                <div
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                  title="Use OpenAI Whisper for accurate transcription — works in Firefox & Safari"
                >
                  <Sparkles className="w-3 h-3 text-primary" />
                  <span>High-accuracy</span>
                  <Switch
                    checked={aiDictation}
                    onCheckedChange={setAiDictation}
                    data-testid="switch-ai-dictation"
                  />
                </div>
              )}
              {/* Auto-copy toggle */}
              {!micUnsupported && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground" title="Auto-copy each finalized sentence to clipboard">
                  <span>Auto-copy</span>
                  <Switch checked={autoCopy} onCheckedChange={setAutoCopy} data-testid="switch-auto-copy" />
                </div>
              )}
              {/* Mic toggle */}
              {!micUnsupported && (
                <Button
                  variant={isListening ? "default" : "outline"}
                  size="sm"
                  onClick={toggleMic}
                  className={`gap-2 rounded-full transition-all ${
                    isListening
                      ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground shadow-lg shadow-destructive/20"
                      : ""
                  }`}
                  data-testid="button-mic-toggle"
                >
                  {isListening ? <><MicOff className="w-4 h-4" /> Stop</> : <><Mic className="w-4 h-4" /> Dictate</>}
                </Button>
              )}
            </div>
          </div>

          <div className="relative group">
            <Textarea
              placeholder={
                isListening
                  ? "Listening... speak now"
                  : "Type, paste, or click Dictate to transcribe your voice..."
              }
              value={displayText}
              onChange={handleTextChange}
              className={`min-h-[240px] resize-y text-lg leading-relaxed p-6 rounded-2xl bg-card shadow-sm focus-visible:ring-primary/20 font-serif transition-all ${
                isListening ? "border-destructive ring-2 ring-destructive/20" : "border-card-border"
              }`}
              data-testid="input-text"
            />
            {isListening && (
              <div className="absolute top-4 left-5 flex items-center gap-2 pointer-events-none">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive" />
                </span>
                <span className="text-xs font-mono text-destructive font-semibold tracking-wide">REC</span>
              </div>
            )}
            <div className="absolute bottom-4 right-6 flex items-center gap-4 text-xs font-mono text-muted-foreground/60 select-none">
              <span data-testid="text-char-count">{displayText.length} chars</span>
              <span>•</span>
              <span data-testid="text-word-count">{wordCount} words</span>
              <span>•</span>
              <span data-testid="text-read-time">~{readingTime} min</span>
            </div>
          </div>
          {isListening && interimText && (
            <p className="text-xs text-muted-foreground italic px-1">
              Recognizing: &ldquo;{interimText}&rdquo;
            </p>
          )}

          {/* Transcript action toolbar */}
          {text && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <Button variant="ghost" size="sm" onClick={handleCopyTranscript} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-copy-transcript">
                {transcriptCopied ? <Check className="w-3.5 h-3.5 text-primary" /> : <Copy className="w-3.5 h-3.5" />}
                {transcriptCopied ? "Copied" : "Copy"}
              </Button>
              <Button variant="ghost" size="sm" onClick={handleDownloadText} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-download-transcript">
                <Download className="w-3.5 h-3.5" /> Download .txt
              </Button>
              {transcriptSegments.length > 0 && (
                <>
                  <Button variant="ghost" size="sm" onClick={handleExportSrt} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-export-srt">
                    <Download className="w-3.5 h-3.5" /> SRT
                  </Button>
                  <Button variant="ghost" size="sm" onClick={handleExportVtt} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-export-vtt">
                    <Download className="w-3.5 h-3.5" /> VTT
                  </Button>
                </>
              )}
              {webhookUrl.trim() && (
                <Button variant="ghost" size="sm" onClick={handleSendToWebhook} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-send-webhook">
                  <Send className="w-3.5 h-3.5" /> Send to webhook
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={handleClearText} className="gap-1.5 rounded-full text-xs h-8 text-muted-foreground hover:text-destructive" data-testid="button-clear-text">
                <Trash2 className="w-3.5 h-3.5" /> Clear
              </Button>
            </div>
          )}
        </div>

        {/* Webhook status badge */}
        {webhookStatus !== "idle" && (
          <div
            className={`flex items-center gap-2 text-xs font-mono px-4 py-2 rounded-full w-fit transition-all ${
              webhookStatus === "sending"
                ? "bg-muted text-muted-foreground"
                : webhookStatus === "ok"
                ? "bg-primary/10 text-primary"
                : "bg-destructive/10 text-destructive"
            }`}
          >
            <Webhook className="w-3.5 h-3.5" />
            {webhookStatus === "sending" && "Sending to webhook..."}
            {webhookStatus === "ok" && "Webhook delivered"}
            {webhookStatus === "err" && `Webhook failed — ${webhookErrMsg}`}
          </div>
        )}

        {/* TTS Controls */}
        <div className="bg-card border rounded-3xl p-6 shadow-sm space-y-8">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Text to Speech
            </span>
            <div
              className="flex items-center gap-2 text-xs text-muted-foreground"
              data-testid="keyboard-shortcuts-legend"
              title="Keyboard shortcuts (active when not typing)"
            >
              <Keyboard className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Shortcuts:</span>
              <kbd className="px-1.5 py-0.5 rounded border bg-background font-mono text-[10px] leading-none">Space</kbd>
              <span className="hidden sm:inline">play/pause</span>
              <span className="text-muted-foreground/50">·</span>
              <kbd className="px-1.5 py-0.5 rounded border bg-background font-mono text-[10px] leading-none">Esc</kbd>
              <span className="hidden sm:inline">stop</span>
            </div>
          </div>

          <div className="flex items-center justify-center gap-4">
            {playStateIsPlaying ? (
              <Button size="lg" onClick={handlePause}
                className="h-16 w-16 rounded-full shadow-lg shadow-primary/20 hover:scale-105 transition-transform"
                data-testid="button-pause">
                <Pause className="w-8 h-8 fill-current" />
              </Button>
            ) : (
              <Button size="lg"
                onClick={playStateIsPaused ? handleResume : handleSpeak}
                disabled={!text.trim() || playStateIsLoading}
                className={`h-16 w-16 rounded-full shadow-lg transition-all ${
                  text.trim() && !playStateIsLoading ? "shadow-primary/20 hover:scale-105" : "opacity-50"
                }`}
                data-testid="button-play">
                {playStateIsLoading ? (
                  <Loader2 className="w-8 h-8 animate-spin" />
                ) : (
                  <Play className="w-8 h-8 fill-current ml-1" />
                )}
              </Button>
            )}
            <Button variant="secondary" size="lg" onClick={handleStop}
              disabled={!playStateIsPlaying && !playStateIsPaused}
              className="h-14 w-14 rounded-full"
              data-testid="button-stop">
              <Square className="w-5 h-5 fill-current" />
            </Button>
            {aiVoice && aiSpeech.audioUrl && (
              <Button
                variant="outline"
                size="lg"
                onClick={handleDownloadMp3}
                className="h-14 rounded-full gap-2 px-5"
                data-testid="button-download-mp3"
                title="Download the rendered audio as MP3"
              >
                <Download className="w-4 h-4" />
                <span className="text-sm font-medium">MP3</span>
              </Button>
            )}
          </div>

          {!aiVoice && (isPlaying || isPaused) && spokenText && (
            <ReadingHighlighter
              text={spokenText}
              currentCharIndex={currentCharIndex}
              isPaused={isPaused}
            />
          )}

          <div className="flex items-start justify-between gap-3 pt-4 border-t flex-wrap">
            <label
              className="flex items-start gap-3 cursor-pointer flex-1 min-w-[260px]"
              data-testid="label-ai-voice-toggle"
            >
              <Switch
                checked={aiVoice}
                onCheckedChange={setAiVoice}
                data-testid="switch-ai-voice"
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Sparkles className="w-3.5 h-3.5 text-primary" />
                  Premium voices (AI)
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Natural-sounding OpenAI voices, MP3 download, and consistent quality across browsers. Uses your Replit AI credits.
                </p>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-3">
              <label className="text-sm font-semibold tracking-wide uppercase text-muted-foreground flex items-center gap-1.5">
                Voice
                {aiVoice && (
                  <Sparkles className="w-3 h-3 text-primary" />
                )}
              </label>
              {aiVoice ? (
                <Select value={aiVoiceName}
                  onValueChange={(val) => setAiVoiceName(val as AiVoice)}>
                  <SelectTrigger className="h-12 rounded-xl bg-background" data-testid="select-ai-voice">
                    <SelectValue placeholder="Select a voice" />
                  </SelectTrigger>
                  <SelectContent>
                    {AI_VOICES.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        <span className="flex items-center gap-2">
                          <span className="capitalize">{v.id}</span>
                          <span className="text-xs text-muted-foreground">— {v.label.split("—")[1]?.trim() || ""}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Select value={selectedVoice?.name}
                  onValueChange={(val) => { const v = voices.find(v => v.name === val); if (v) setVoice(v); }}>
                  <SelectTrigger className="h-12 rounded-xl bg-background" data-testid="select-voice">
                    <SelectValue placeholder="Select a voice" />
                  </SelectTrigger>
                  <SelectContent>
                    {voices.map((voice) => (
                      <SelectItem key={voice.name} value={voice.name}>
                        <span className="flex items-center gap-2">
                          <span>{voice.name}</span>
                          <span className="text-xs text-muted-foreground">{voice.lang}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex justify-between text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  <label>Speed</label><span className="text-foreground font-mono">{rate.toFixed(1)}x</span>
                </div>
                <Slider min={0.5} max={2} step={0.1} value={[rate]}
                  onValueChange={([v]) => setRate(v)} className="py-1" data-testid="slider-rate" />
              </div>
              <div className="space-y-3">
                <div className="flex justify-between text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  <label>Pitch</label><span className="text-foreground font-mono">{pitch.toFixed(1)}</span>
                </div>
                <Slider min={0} max={2} step={0.1} value={[pitch]}
                  onValueChange={([v]) => setPitch(v)} className="py-1" data-testid="slider-pitch" />
              </div>
            </div>
          </div>
        </div>

        <div id="ai-upgrade-anchor" className="rounded-2xl scroll-mt-6 transition-shadow">
          <VoiceAssistant onSpeak={speakText} />
        </div>

        {/* Webhook config card */}
        {!micUnsupported && (
          <div className="bg-card border rounded-2xl p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                <Zap className="w-4 h-4 text-primary" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Webhook — pipe transcripts to any AI or tool</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Each finalized sentence is POSTed as JSON. Works with Zapier, Make, n8n, your own server, or any CORS-enabled endpoint.
                </p>
              </div>
            </div>

            <div className="flex gap-2">
              <Input
                placeholder="https://your-endpoint.com/hook"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                className="font-mono text-sm rounded-xl"
                data-testid="input-webhook-url"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!webhookUrl.trim()}
                onClick={handleTestWebhook}
                className="shrink-0 rounded-xl gap-1.5"
                data-testid="button-test-webhook"
              >
                <Send className="w-4 h-4" /> Test
              </Button>
            </div>

            {/* Speak responses toggle */}
            <label className="flex items-start gap-3 p-3 rounded-xl bg-muted/40 hover:bg-muted/70 cursor-pointer transition-colors">
              <Switch
                checked={speakResponse}
                onCheckedChange={setSpeakResponse}
                data-testid="switch-speak-response"
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Volume2 className="w-3.5 h-3.5 text-primary" />
                  Speak the webhook response
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Turns SpeakIt into a voice frontend for any AI. Plain text, <code className="bg-background px-1 rounded">{`{text}`}</code>, <code className="bg-background px-1 rounded">{`{response}`}</code>, OpenAI &amp; Anthropic shapes are auto-detected.
                </p>
              </div>
            </label>

            {webhookUrl && (
              <div className="text-xs text-muted-foreground font-mono bg-muted rounded-lg px-3 py-2 break-all">
                POST → {`{ "text": "...", "chunk": "...", "timestamp": "..." }`}
              </div>
            )}
          </div>
        )}

        {/* Integration docs */}
        <Collapsible className="border rounded-2xl bg-card overflow-hidden">
          <CollapsibleTrigger
            className="w-full flex items-center justify-between p-6 hover:bg-muted/50 transition-colors"
            data-testid="button-integration-toggle"
          >
            <div>
              <h3 className="font-semibold text-left">Integration guide</h3>
              <p className="text-sm text-muted-foreground text-left mt-1">
                URL params, webhooks, JavaScript API — all free, no keys needed
              </p>
            </div>
            <ChevronDown className="w-5 h-5 text-muted-foreground" />
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t">
            <Tabs defaultValue="tts" className="p-6 space-y-4">
              <TabsList className="w-full">
                <TabsTrigger value="tts" className="flex-1">Text to Speech</TabsTrigger>
                <TabsTrigger value="reader" className="flex-1">Reader Mode</TabsTrigger>
                <TabsTrigger value="stt" className="flex-1">Speech to Text</TabsTrigger>
                <TabsTrigger value="premium" className="flex-1 gap-1.5" data-testid="tab-premium">
                  <Sparkles className="w-3 h-3" /> Premium
                </TabsTrigger>
                <TabsTrigger value="chat" className="flex-1 gap-1.5" data-testid="tab-chat">
                  <MessageSquare className="w-3 h-3" /> Chat
                </TabsTrigger>
                <TabsTrigger value="js" className="flex-1">JavaScript</TabsTrigger>
              </TabsList>

              {/* TTS tab */}
              <TabsContent value="tts" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Open a URL with <code className="bg-muted px-1 rounded">?text=</code> to pre-fill and optionally auto-play — no sign-up, no API key.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pre-fill text</div>
                  <CodeBlock>{`${origin}/?text=Hello+World`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-play on load</div>
                  <CodeBlock>{`${origin}/?text=Your+text+here&autoplay=true`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dynamic (URL-encoded)</div>
                  <CodeBlock>{`${origin}/?text=\${encodeURIComponent(text)}&autoplay=true`}</CodeBlock>
                </div>
                <Button onClick={handleCopyTtsLink} variant="secondary" size="sm"
                  className="gap-2 rounded-full" data-testid="button-copy-tts-link">
                  <LinkIcon className="w-3.5 h-3.5" />
                  Copy link for current text
                </Button>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Param</th>
                        <th className="px-4 py-2.5 text-left font-medium">Type</th>
                        <th className="px-4 py-2.5 text-left font-medium">What it does</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?text</td><td className="px-4 py-2.5 text-muted-foreground font-mono">string</td><td className="px-4 py-2.5">Text to speak (URL-encoded)</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?autoplay</td><td className="px-4 py-2.5 text-muted-foreground font-mono">boolean</td><td className="px-4 py-2.5">Start speaking immediately</td></tr>
                    </tbody>
                  </table>
                </div>
              </TabsContent>

              {/* Reader Mode tab */}
              <TabsContent value="reader" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Drop a document or paste an article URL — SpeakIt extracts the readable text and reads it aloud. Auto-load any article by passing <code className="bg-muted px-1 rounded">?url=</code> in the link.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-load an article</div>
                  <CodeBlock>{`${origin}/?url=https://example.com/article`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-load &amp; auto-play</div>
                  <CodeBlock>{`${origin}/?url=https://example.com/article&autoplay=true`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Server-side fetch endpoint (curl)</div>
                  <CodeBlock>{`curl -X POST ${origin}/api/reader/fetch \\
  -H "Content-Type: application/json" \\
  -d '{"url": "https://example.com/article"}'

# Response:
# {
#   "title":     "Article title",
#   "byline":    "Author name",
#   "siteName":  "Example.com",
#   "text":      "Full readable article body…",
#   "sourceUrl": "https://example.com/article"
# }`}</CodeBlock>
                </div>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Source</th>
                        <th className="px-4 py-2.5 text-left font-medium">Supported types</th>
                        <th className="px-4 py-2.5 text-left font-medium">Limit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Documents</td><td className="px-4 py-2.5 text-muted-foreground">.txt, .md, .csv, .json, .xml, .html</td><td className="px-4 py-2.5">10 MB</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">PDF</td><td className="px-4 py-2.5 text-muted-foreground">.pdf (embedded text only — no OCR)</td><td className="px-4 py-2.5">10 MB</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Word</td><td className="px-4 py-2.5 text-muted-foreground">.docx</td><td className="px-4 py-2.5">10 MB</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Audio</td><td className="px-4 py-2.5 text-muted-foreground">.mp3, .wav, .m4a, .webm, .ogg → AI integration required</td><td className="px-4 py-2.5">—</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">URL</td><td className="px-4 py-2.5 text-muted-foreground">Any public http(s) article (Mozilla Readability)</td><td className="px-4 py-2.5">5 MB</td></tr>
                    </tbody>
                  </table>
                </div>
              </TabsContent>

              {/* STT tab */}
              <TabsContent value="stt" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Auto-start the mic and stream transcripts to any tool. Combine with <code className="bg-muted px-1 rounded">speakresponse=true</code> to play the API's reply aloud — full voice loop, zero API keys.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-start mic</div>
                  <CodeBlock>{`${origin}/?autorecord=true`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Voice assistant link (start mic + webhook + speak reply)</div>
                  <CodeBlock>{sttShareUrl}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Webhook payload (JSON POST)</div>
                  <CodeBlock>{`{\n  "text": "full transcript so far",\n  "chunk": "last recognized sentence",\n  "timestamp": "2024-01-01T12:00:00.000Z"\n}`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Speakable response shapes (auto-detected)</div>
                  <CodeBlock>{`"plain string"\n{ "text": "..." }\n{ "response": "..." }\n{ "message": "..." }\n{ "reply": "..." }\n// OpenAI:    { "choices": [{ "message": { "content": "..." } }] }\n// Anthropic: { "content": [{ "type": "text", "text": "..." }] }`}</CodeBlock>
                </div>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Param</th>
                        <th className="px-4 py-2.5 text-left font-medium">Type</th>
                        <th className="px-4 py-2.5 text-left font-medium">What it does</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?autorecord</td><td className="px-4 py-2.5 text-muted-foreground font-mono">boolean</td><td className="px-4 py-2.5">Start mic automatically on load</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?webhook</td><td className="px-4 py-2.5 text-muted-foreground font-mono">URL</td><td className="px-4 py-2.5">Endpoint to POST each transcript chunk to</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?speakresponse</td><td className="px-4 py-2.5 text-muted-foreground font-mono">boolean</td><td className="px-4 py-2.5">Speak the webhook response aloud</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">?lang</td><td className="px-4 py-2.5 text-muted-foreground font-mono">BCP-47</td><td className="px-4 py-2.5">e.g. <code className="bg-muted px-1 rounded">es-ES</code>, <code className="bg-muted px-1 rounded">ja-JP</code></td></tr>
                    </tbody>
                  </table>
                </div>
              </TabsContent>

              {/* Premium tab */}
              <TabsContent value="premium" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Premium mode upgrades both engines using OpenAI via Replit AI integrations — no API key handling on your side. Toggles persist in localStorage and stay opt-in; the free Web Speech tier remains the default.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Setup</div>
                  <p className="text-sm">
                    Premium endpoints rely on the OpenAI integration being provisioned on this server (<code className="bg-muted px-1 rounded">AI_INTEGRATIONS_OPENAI_BASE_URL</code> and <code className="bg-muted px-1 rounded">AI_INTEGRATIONS_OPENAI_API_KEY</code>). When the integration is missing the toggles still appear, but Play and Dictate will surface a clear error and you should add the OpenAI integration to the project.
                  </p>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Voices</div>
                  <p className="text-sm">
                    Six OpenAI voices: <code className="bg-muted px-1 rounded">alloy</code>, <code className="bg-muted px-1 rounded">echo</code>, <code className="bg-muted px-1 rounded">fable</code>, <code className="bg-muted px-1 rounded">onyx</code>, <code className="bg-muted px-1 rounded">nova</code>, <code className="bg-muted px-1 rounded">shimmer</code>. Speed is applied client-side via <code className="bg-muted px-1 rounded">audio.playbackRate</code> so the saved MP3 always plays at 1×.
                  </p>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">MP3 export</div>
                  <p className="text-sm">
                    After playing once in premium mode, the <strong>MP3</strong> button next to Play downloads the rendered audio. Filename: <code className="bg-muted px-1 rounded">speakit-{aiVoiceName}-&lt;timestamp&gt;.mp3</code>.
                  </p>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">High-accuracy dictation</div>
                  <p className="text-sm">
                    Drives <code className="bg-muted px-1 rounded">MediaRecorder</code> in 5-second chunks and sends each chunk to Whisper (<code className="bg-muted px-1 rounded">gpt-4o-mini-transcribe</code>). Works in <strong>Firefox &amp; Safari</strong> where the Web Speech API is unreliable.
                  </p>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">curl — Text to MP3</div>
                  <CodeBlock>{`curl -X POST ${origin}/api/tts \\
  -H "Content-Type: application/json" \\
  -H "X-Speakit-Client: 1" \\
  -d '{"text": "Hello world", "voice": "nova"}' \\
  --output speech.mp3`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">curl — Whisper transcribe (multipart)</div>
                  <CodeBlock>{`curl -X POST '${origin}/api/stt?language=en' \\
  -H "X-Speakit-Client: 1" \\
  -F "file=@recording.webm;type=audio/webm"
# → { "text": "...", "language": "english" }`}</CodeBlock>
                </div>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Endpoint</th>
                        <th className="px-4 py-2.5 text-left font-medium">Model</th>
                        <th className="px-4 py-2.5 text-left font-medium">Limits</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">POST /api/tts</td><td className="px-4 py-2.5 text-muted-foreground font-mono">gpt-audio</td><td className="px-4 py-2.5">8000 chars per call · billed per audio output token</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">POST /api/stt</td><td className="px-4 py-2.5 text-muted-foreground font-mono">gpt-4o-mini-transcribe</td><td className="px-4 py-2.5">25 MB per chunk · billed per audio input minute</td></tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground">
                  Costs flow through your Replit AI credits — see your Replit billing dashboard for current per-minute / per-token rates.
                </p>
              </TabsContent>

              {/* Chat mode tab */}
              <TabsContent value="chat" className="space-y-4 mt-4" data-testid="tab-chat-content">
                <p className="text-sm text-muted-foreground">
                  Chat mode turns SpeakIt into a hands-free voice assistant for your webhook. Each utterance is posted with the full conversation history so your backend keeps multi-turn context.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open chat mode</div>
                  <CodeBlock>{`${origin}/chat`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Redirect via query param</div>
                  <CodeBlock>{`${origin}/?mode=chat`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Webhook payload (POST JSON)</div>
                  <CodeBlock>{`{
  "text": "latest user message",
  "messages": [
    { "role": "user",      "content": "Hi there" },
    { "role": "assistant", "content": "Hello! How can I help?" },
    { "role": "user",      "content": "latest user message" }
  ],
  "timestamp": "2024-01-01T12:00:00.000Z"
}`}</CodeBlock>
                  <p className="text-sm text-muted-foreground">
                    The <code className="bg-muted px-1 rounded">messages</code> array is OpenAI-compatible — point your webhook straight at an LLM, or unwrap and forward as needed. Replies are parsed with the same shapes as the home-page webhook (plain string, <code className="bg-muted px-1 rounded">{`{text}`}</code>, OpenAI / Anthropic responses).
                  </p>
                </div>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Feature</th>
                        <th className="px-4 py-2.5 text-left font-medium">Where</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Conversation history</td><td className="px-4 py-2.5 text-muted-foreground">Persisted in <code className="bg-muted px-1 rounded">localStorage</code> (survives reloads)</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Auto-speak replies</td><td className="px-4 py-2.5 text-muted-foreground">Toggle in the chat header</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Export</td><td className="px-4 py-2.5 text-muted-foreground">Copy, JSON, or Markdown from the toolbar</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Webhook + language</td><td className="px-4 py-2.5 text-muted-foreground">Shared with the home-page settings</td></tr>
                    </tbody>
                  </table>
                </div>
              </TabsContent>

              {/* JS API tab */}
              <TabsContent value="js" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Embed SpeakIt in an iframe and control it with <code className="bg-muted px-1 rounded">postMessage</code>, or open it as a popup and listen for transcript events.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Embed in iframe</div>
                  <CodeBlock>{`<iframe\n  src="${origin}/?autorecord=true&webhook=https://your-api.com/hook"\n  allow="microphone"\n  width="100%" height="600"\n></iframe>`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Receive transcripts (parent window)</div>
                  <CodeBlock>{`window.addEventListener('message', (e) => {\n  if (e.data?.type === 'speakit:transcript') {\n    console.log('full:', e.data.text);\n    console.log('latest sentence:', e.data.chunk);\n  }\n});`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Send text to speak (parent → iframe)</div>
                  <CodeBlock>{`const frame = document.querySelector('iframe');\nframe.contentWindow.postMessage(\n  { type: 'speakit:speak', text: 'Hello from my app!' },\n  '*'\n);\n\n// Stop playback:\nframe.contentWindow.postMessage({ type: 'speakit:stop' }, '*');`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open as popup &amp; listen</div>
                  <CodeBlock>{`const win = window.open('${origin}/?autorecord=true');\nwindow.addEventListener('message', (e) => {\n  if (e.data?.type === 'speakit:transcript') {\n    fetch('/api/process', { method: 'POST', body: JSON.stringify(e.data) });\n  }\n});`}</CodeBlock>
                </div>
                <div className="rounded-xl border overflow-hidden text-sm mt-2">
                  <table className="w-full">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-medium">Message type</th>
                        <th className="px-4 py-2.5 text-left font-medium">Direction</th>
                        <th className="px-4 py-2.5 text-left font-medium">Payload</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      <tr><td className="px-4 py-2.5 font-mono text-primary">speakit:speak</td><td className="px-4 py-2.5 text-muted-foreground">parent → SpeakIt</td><td className="px-4 py-2.5 font-mono">{`{ text: string }`}</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">speakit:stop</td><td className="px-4 py-2.5 text-muted-foreground">parent → SpeakIt</td><td className="px-4 py-2.5 font-mono">—</td></tr>
                      <tr><td className="px-4 py-2.5 font-mono text-primary">speakit:transcript</td><td className="px-4 py-2.5 text-muted-foreground">SpeakIt → parent</td><td className="px-4 py-2.5 font-mono">{`{ text, chunk, timestamp }`}</td></tr>
                    </tbody>
                  </table>
                </div>
              </TabsContent>
            </Tabs>
          </CollapsibleContent>
        </Collapsible>

        {/* History Panel */}
        <HistoryPanel
          history={history}
          onSelect={handleSelectHistory}
          onRemove={removeItem}
          onClear={clearHistory}
        />

      </div>
    </div>
  );
}
