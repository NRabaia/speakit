import { useState, useEffect, useRef, useCallback, memo } from "react";
import { Link, useLocation } from "wouter";
import { useSpeech } from "@/hooks/useSpeech";
import { useRecognition } from "@/hooks/useRecognition";
import { useAiSpeech, AI_VOICES, type AiVoice } from "@/hooks/useAiSpeech";
import { useAiRecognition } from "@/hooks/useAiRecognition";
import { useHistory } from "@/hooks/useHistory";
import { HistoryPanel } from "@/components/HistoryPanel";
import { useReadingQueue, type QueueItem } from "@/hooks/useReadingQueue";
import { QueuePanel } from "@/components/QueuePanel";
import { ReadingHighlighter } from "@/components/ReadingHighlighter";
import { ReaderMode, type LoadedBook } from "@/components/ReaderMode";
import { VoiceAssistant } from "@/components/VoiceAssistant";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTheme } from "@/components/ThemeProvider";
import {
  Play, Pause, Square, Moon, Sun, LinkIcon, AlertCircle,
  Mic, MicOff, Copy, Check, Webhook, Zap, ChevronDown,
  Languages, Trash2, Download, Send, Volume2, Keyboard,
  Sparkles, Loader2, MessageSquare, Clock, FileText,
  BookOpen, ChevronLeft, ChevronRight, Crosshair, Scissors,
} from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

// Format ms → "HH:MM:SS,mmm" for SRT or "HH:MM:SS.mmm" for VTT.
function formatTimestamp(ms: number, sep: "," | "." = "."): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safe / 1000);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  const mmm = String(safe % 1000).padStart(3, "0");
  return `${hh}:${mm}:${ss}${sep}${mmm}`;
}

// Parse a free-form timestamp into milliseconds. Accepts "HH:MM:SS.mmm",
// "MM:SS.mmm", "SS.mmm", or plain "1234" (treated as ms). Comma is allowed
// as the millisecond separator (SRT-style). Returns null on bad input.
function parseTimestamp(input: string): number | null {
  const t = input.trim();
  if (!t) return null;
  const norm = t.replace(",", ".");
  // Strict shapes: "S", "S.mmm", "M:SS[.mmm]", "H:MM:SS[.mmm]", or a bare
  // integer >=1000 interpreted as raw milliseconds. Reject incomplete forms
  // like "1:" or ":" so a bad blur doesn't silently commit to 0/junk.
  const reHMS = /^(\d+):([0-5]?\d):([0-5]?\d)(?:\.(\d{1,3}))?$/;
  const reMS = /^(\d+):([0-5]?\d)(?:\.(\d{1,3}))?$/;
  const reS = /^(\d+)(?:\.(\d{1,3}))?$/;
  let h = 0,
    mn = 0,
    s = 0,
    ms = 0;
  let m: RegExpMatchArray | null;
  if ((m = norm.match(reHMS))) {
    h = +m[1];
    mn = +m[2];
    s = +m[3];
    ms = m[4] ? +m[4].padEnd(3, "0") : 0;
  } else if ((m = norm.match(reMS))) {
    mn = +m[1];
    s = +m[2];
    ms = m[3] ? +m[3].padEnd(3, "0") : 0;
  } else if ((m = norm.match(reS))) {
    const whole = +m[1];
    // Bare integers like "1234" without a decimal point are interpreted as
    // raw milliseconds — matches the read-out for sub-second cues.
    if (!m[2] && whole >= 1000) return whole;
    s = whole;
    ms = m[2] ? +m[2].padEnd(3, "0") : 0;
  } else {
    return null;
  }
  return (h * 3600 + mn * 60 + s) * 1000 + ms;
}

// Controlled timestamp input: holds local draft string so the user can
// type freely (e.g. typing "1:" before the seconds), then commits an
// integer ms value on blur or Enter when the draft parses cleanly.
// Reverts the draft when external `value` changes (e.g. another row was
// merged into this one) or when the input is invalid on blur.
const SegmentTimestampInput = memo(function SegmentTimestampInput({
  value,
  onCommit,
  testId,
  ariaLabel,
}: {
  value: number;
  onCommit: (ms: number) => void;
  testId: string;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState(() => formatTimestamp(value, "."));
  const lastSyncedRef = useRef(value);
  useEffect(() => {
    if (value !== lastSyncedRef.current) {
      lastSyncedRef.current = value;
      setDraft(formatTimestamp(value, "."));
    }
  }, [value]);
  return (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const ms = parseTimestamp(draft);
        if (ms == null) {
          setDraft(formatTimestamp(value, "."));
          return;
        }
        if (ms !== value) {
          lastSyncedRef.current = ms;
          onCommit(ms);
        }
        setDraft(formatTimestamp(ms, "."));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
      className="h-7 w-[88px] text-[11px] font-mono px-2 tabular-nums"
      aria-label={ariaLabel}
      data-testid={testId}
    />
  );
});
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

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
  const {
    queue,
    addArticle: addArticleToQueue,
    addBook: addBookToQueue,
    updateProgress: updateQueueProgress,
    touchLastRead: touchQueueItem,
    removeItem: removeQueueItem,
    clear: clearQueue,
    findArticleId,
    findBookId,
    pendingResume,
    requestResume,
    clearPendingResume,
  } = useReadingQueue();
  // Active queue item the player is reading; resume base is the absolute
  // char offset Resume started from so slice-relative boundary events can
  // be translated back to absolute positions before persisting.
  const [activeQueueId, setActiveQueueId] = useState<string | null>(null);
  const activeResumeBaseRef = useRef(0);
  const activeQueueTextRef = useRef<string>("");
  const [origin, setOrigin] = useState("");

  // STT state
  const confirmedTextRef = useRef(text);
  const [interimText, setInterimText] = useState("");

  // Timestamped transcript segments captured from STT — used for SRT/VTT/JSON
  // export. Each segment is one finalized recognition chunk with start/end ms
  // measured against *active* dictation time (pauses are excluded so cues line
  // up with the spoken audio). Persisted in localStorage so reloads survive.
  const [transcriptSegments, setTranscriptSegments] = useState<
    Array<{
      text: string;
      startMs: number;
      endMs: number;
      // Optional per-word timing (premium dictation only). When present each
      // entry carries session-relative ms for tighter karaoke-style cues.
      words?: Array<{ text: string; startMs: number; endMs: number }>;
    }>
  >([]);
  // sessionStartMsRef holds a `performance.now()` value; we shift it forward
  // by the duration of every pause so `now - sessionStart` always equals the
  // elapsed *active* dictation time.
  const sessionStartMsRef = useRef<number | null>(null);
  const lastSegmentEndMsRef = useRef<number>(0);
  // When dictation is paused (mic stopped while segments exist) we record the
  // pause time so the next start can shift sessionStart forward.
  const pauseStartedAtRef = useRef<number | null>(null);
  // Wall-clock Date the dictation session began — used in export filenames.
  const sessionStartDateRef = useRef<Date | null>(null);
  // Show the timestamped Segments panel underneath the textarea.
  const [showSegments, setShowSegments] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const SEGMENTS_STORAGE_KEY = "speakit:segments:v1";
  type StoredSegments = {
    segments: Array<{
      text: string;
      startMs: number;
      endMs: number;
      words?: Array<{ text: string; startMs: number; endMs: number }>;
    }>;
    sessionStartIso: string | null;
    text?: string;
  };
  // Track whether the initial restore has run, so the persistence effect
  // doesn't fire (and clobber storage) before we've had a chance to load.
  const hydratedRef = useRef(false);

  // Restore persisted segments + transcript on mount. We persist `text` too so
  // the toolbar (Download/Segments/Clear) and the textarea contents stay in
  // sync with the cues — otherwise reload would orphan the segments.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SEGMENTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredSegments;
        if (Array.isArray(parsed.segments) && parsed.segments.length) {
          setTranscriptSegments(parsed.segments);
          const last = parsed.segments[parsed.segments.length - 1];
          lastSegmentEndMsRef.current = last.endMs;
        }
        if (parsed.sessionStartIso) {
          const d = new Date(parsed.sessionStartIso);
          if (!isNaN(d.getTime())) sessionStartDateRef.current = d;
        }
        if (typeof parsed.text === "string" && parsed.text) {
          confirmedTextRef.current = parsed.text;
          setText(parsed.text);
        } else if (Array.isArray(parsed.segments) && parsed.segments.length) {
          // Older payloads omitted `text`; reconstruct from segments using
          // the same canonical join so the textarea matches the cues after
          // reload (otherwise edits would start from an empty body).
          const joined = parsed.segments.map((s) => s.text).join(" ");
          confirmedTextRef.current = joined;
          setText(joined);
        }
      }
    } catch {}
    hydratedRef.current = true;
    // setText identity is stable from useSpeech; intentional one-shot mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist segments + transcript text whenever they change. Skip writing when
  // there's nothing to save so handleClearText()'s removeItem stays effective
  // and we don't recreate the key with an empty payload.
  useEffect(() => {
    if (!hydratedRef.current) return;
    try {
      if (transcriptSegments.length === 0 && !text) {
        localStorage.removeItem(SEGMENTS_STORAGE_KEY);
        return;
      }
      const payload: StoredSegments = {
        segments: transcriptSegments,
        sessionStartIso: sessionStartDateRef.current?.toISOString() ?? null,
        text,
      };
      localStorage.setItem(SEGMENTS_STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }, [transcriptSegments, text]);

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
    // Full-text play resets the resume base so a subsequent Resume
    // doesn't double-offset.
    activeResumeBaseRef.current = 0;
    activeQueueTextRef.current = text;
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
      // Detach from any active queue item.
      setActiveQueueId(null);
      activeResumeBaseRef.current = 0;
      activeQueueTextRef.current = "";
      clearPendingResume();
    },
    [setText, clearPendingResume],
  );

  // Persist resume position only while the boundary events belong to the
  // active queue item. Two guards prevent stale-data writes: the spoken
  // text must equal the item's suffix starting at the resume base, and
  // the slice-relative charIndex is shifted back to absolute coordinates.
  // Note: AI voice playback doesn't fire boundary events here, so resume
  // tracking is currently free-voice only.
  useEffect(() => {
    if (!activeQueueId) return;
    if (currentCharIndex < 0) return;
    const fullText = activeQueueTextRef.current;
    const base = activeResumeBaseRef.current;
    if (!fullText) return;
    const expectedSuffix = base > 0 ? fullText.slice(base) : fullText;
    if (spokenText !== expectedSuffix) return;
    updateQueueProgress(activeQueueId, base + currentCharIndex);
  }, [
    activeQueueId,
    currentCharIndex,
    spokenText,
    updateQueueProgress,
  ]);

  // Keep confirmedTextRef in sync with manual edits
  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      confirmedTextRef.current = e.target.value;
      setText(e.target.value);
      setInterimText("");
      // Manual typing detaches the active queue item.
      if (activeQueueId) setActiveQueueId(null);
      activeResumeBaseRef.current = 0;
      activeQueueTextRef.current = "";
      clearPendingResume();
    },
    [setText, activeQueueId, clearPendingResume],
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
    (
      chunk: string,
      chunkStartAbsMs?: number,
      chunkEndAbsMs?: number,
      words?: Array<{ text: string; startMs: number; endMs: number }>,
    ) => {
      const fullText = confirmedTextRef.current;

      // Record timestamped segment for subtitle export. The recognition hook
      // gives us absolute performance.now() values bracketing the audio for
      // this chunk; convert them to session-relative ms (clamped so monotonic)
      // and round small gaps to preserve real silence between utterances.
      if (
        sessionStartMsRef.current != null &&
        chunkStartAbsMs != null &&
        chunkEndAbsMs != null
      ) {
        const sessionStart = sessionStartMsRef.current;
        let startMs = Math.max(0, chunkStartAbsMs - sessionStart);
        // Don't let a chunk overlap a previously emitted one (recognizer
        // drift can occasionally produce out-of-order timestamps).
        startMs = Math.max(startMs, lastSegmentEndMsRef.current);
        let endMs = Math.max(startMs + 100, chunkEndAbsMs - sessionStart);
        lastSegmentEndMsRef.current = endMs;
        const trimmed = chunk.trim();
        if (trimmed) {
          // Convert word ms (absolute performance.now) → session-relative,
          // then clamp into [startMs, endMs] so per-word cues never escape
          // their parent segment's bracket. Drop empties + sort defensively.
          const sessionWords = words
            ?.map((w) => ({
              text: w.text,
              startMs: Math.max(
                startMs,
                Math.min(endMs, w.startMs - sessionStart),
              ),
              endMs: Math.max(
                startMs,
                Math.min(endMs, w.endMs - sessionStart),
              ),
            }))
            .filter((w) => w.text.trim().length > 0 && w.endMs > w.startMs)
            .sort((a, b) => a.startMs - b.startMs);
          setTranscriptSegments((prev) => [
            ...prev,
            {
              text: trimmed,
              startMs,
              endMs,
              ...(sessionWords && sessionWords.length
                ? { words: sessionWords }
                : {}),
            },
          ]);
        }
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
  // webhook firing / postMessage all keep working. Word-level timing (when
  // available from whisper-1) flows through the optional 4th argument.
  const handleAiFinal = useCallback(
    (
      chunk: string,
      startMs: number,
      endMs: number,
      words?: Array<{ text: string; startMs: number; endMs: number }>,
    ) => {
      handleTranscript(chunk, true);
      handleFinalTranscript(chunk, startMs, endMs, words);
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

  // Initialize/advance the subtitle timing session synchronously, BEFORE
  // recognition can emit results. Cases:
  //  - Brand-new session: stamp sessionStart to now, reset cursors, set wall
  //    clock for filenames.
  //  - Restored from localStorage (lastSegmentEndMsRef > 0 but sessionStart
  //    null): rewind sessionStart so `now - sessionStart === last end`, so
  //    new segments continue the existing timeline instead of starting at 0.
  //  - Resuming after pause: shift sessionStart forward by paused duration.
  const beginSession = useCallback(() => {
    if (sessionStartMsRef.current == null) {
      const carry = lastSegmentEndMsRef.current;
      sessionStartMsRef.current = performance.now() - carry;
      if (sessionStartDateRef.current == null) {
        // Subtract carry so the wall-clock "session start" still corresponds
        // to t=0 of the segment timeline (matches export filename semantics).
        sessionStartDateRef.current = new Date(Date.now() - carry);
      }
      pauseStartedAtRef.current = null;
    } else if (pauseStartedAtRef.current != null) {
      const pausedFor = performance.now() - pauseStartedAtRef.current;
      sessionStartMsRef.current += pausedFor;
      pauseStartedAtRef.current = null;
    }
  }, []);

  const toggleMic = useCallback(() => {
    const willStart = !isListening;
    if (willStart) beginSession();
    if (usePremiumMic) aiRec.toggle();
    else toggleMicFree();
  }, [isListening, beginSession, usePremiumMic, aiRec, toggleMicFree]);

  const startMic = useCallback(() => {
    beginSession();
    if (usePremiumMic) aiRec.start();
    else startMicFree();
  }, [beginSession, usePremiumMic, aiRec, startMicFree]);

  // Stop the *other* engine when the user flips the dictation toggle so we
  // never have two recorders contending for the mic.
  useEffect(() => {
    if (usePremiumMic) stopMicFree();
    else aiRec.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usePremiumMic]);

  // Stamp the pause time when the recognizer transitions to idle so the next
  // start() can shift sessionStart forward (start init now happens
  // synchronously in beginSession()).
  useEffect(() => {
    if (
      !isListening &&
      sessionStartMsRef.current != null &&
      pauseStartedAtRef.current == null
    ) {
      pauseStartedAtRef.current = performance.now();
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
    pauseStartedAtRef.current = null;
    sessionStartDateRef.current = null;
    setShowSegments(false);
    try {
      localStorage.removeItem(SEGMENTS_STORAGE_KEY);
    } catch {}
  };

  const handleReaderLoad = useCallback(
    (loaded: string, source?: string, sourceUrl?: string) => {
      confirmedTextRef.current = loaded;
      setText(loaded);
      setInterimText("");
      // Loading non-book content clears any open book so the chapter
      // navigator can't act on unrelated text.
      setCurrentBook(null);
      setCurrentChapterIdx(0);
      // Prefer canonical URL as dedupe key so revisits collapse even
      // when the display label differs.
      const displayLabel = source ?? "Pasted article";
      const dedupeKey = sourceUrl ?? displayLabel;
      const title = (loaded.split("\n", 1)[0] || displayLabel).slice(0, 200);
      const existingId = findArticleId(dedupeKey);
      const outcome = addArticleToQueue({
        source: dedupeKey,
        title,
        text: loaded,
      });
      if (outcome.ok) {
        setActiveQueueId(outcome.id);
      } else if (outcome.reason === "quota") {
        setActiveQueueId(existingId);
        showToast(
          "err",
          "Article too large to save to your listening queue. It will play this session but won't persist.",
        );
      } else {
        setActiveQueueId(existingId);
      }
      activeResumeBaseRef.current = 0;
      activeQueueTextRef.current = loaded;
      clearPendingResume();
      if (source && outcome.ok) showToast("info", `Loaded "${source}"`);
    },
    [setText, showToast, addArticleToQueue, findArticleId, clearPendingResume],
  );

  // EPUB book state — chapter selector + per-book reading position memory.
  const [currentBook, setCurrentBook] = useState<LoadedBook | null>(null);
  const [currentChapterIdx, setCurrentChapterIdx] = useState(0);

  const bookPositionKey = (id: string) =>
    `speakit:book:${id.replace(/[^a-zA-Z0-9:_-]/g, "_")}`;

  const loadChapter = useCallback(
    (book: LoadedBook, idx: number) => {
      const safeIdx = Math.max(0, Math.min(idx, book.chapters.length - 1));
      const chapter = book.chapters[safeIdx];
      if (!chapter) return;
      setCurrentChapterIdx(safeIdx);
      const header = `${book.title} — ${chapter.title}`;
      const body = `${header}\n\n${chapter.text}`;
      confirmedTextRef.current = body;
      setText(body);
      setInterimText("");
      try {
        localStorage.setItem(bookPositionKey(book.bookId), String(safeIdx));
      } catch {
        // localStorage may be disabled; non-fatal
      }
    },
    [setText],
  );

  const handleReaderLoadBook = useCallback(
    (book: LoadedBook) => {
      setCurrentBook(book);
      let startIdx = 0;
      try {
        const stored = localStorage.getItem(bookPositionKey(book.bookId));
        if (stored != null) {
          const n = parseInt(stored, 10);
          if (Number.isFinite(n) && n >= 0 && n < book.chapters.length) {
            startIdx = n;
          }
        }
      } catch {
        // localStorage may be disabled
      }
      loadChapter(book, startIdx);
      // Mirror into the queue; chapter resume continues to live in
      // `speakit:book:<bookId>` so re-loading restores the page.
      const sourceLabel = `${book.title} (EPUB)`;
      const existingId = findBookId(book.bookId);
      const outcome = addBookToQueue({
        source: sourceLabel,
        book: {
          bookId: book.bookId,
          title: book.title,
          chapters: book.chapters,
        },
      });
      if (outcome.ok) {
        setActiveQueueId(outcome.id);
      } else if (outcome.reason === "quota") {
        setActiveQueueId(existingId);
        showToast(
          "err",
          "Book too large to save to your listening queue. It will play this session but won't persist.",
        );
      } else {
        setActiveQueueId(existingId);
      }
      activeResumeBaseRef.current = 0;
      // Books speak one chapter at a time; track the chapter body that
      // loadChapter put into the textarea (with the same header prefix).
      activeQueueTextRef.current = `${book.title} — ${book.chapters[startIdx].title}\n\n${book.chapters[startIdx].text}`;
      clearPendingResume();
      const resumeNote =
        startIdx > 0
          ? ` · resumed at "${book.chapters[startIdx].title}"`
          : "";
      showToast(
        "info",
        `Loaded "${book.title}" (${book.chapters.length} chapter${book.chapters.length === 1 ? "" : "s"})${resumeNote}`,
      );
    },
    [loadChapter, showToast, addBookToQueue, findBookId, clearPendingResume],
  );

  const handleSelectQueueItem = useCallback(
    (item: QueueItem) => {
      if (item.kind === "book") {
        // Re-enter the book navigator. handleReaderLoadBook already
        // restores the saved chapter from `speakit:book:<bookId>`.
        handleReaderLoadBook({
          bookId: item.book.bookId,
          title: item.book.title,
          chapters: item.book.chapters,
        });
        return;
      }
      confirmedTextRef.current = item.text;
      setText(item.text);
      setInterimText("");
      setCurrentBook(null);
      setCurrentChapterIdx(0);
      setActiveQueueId(item.id);
      activeResumeBaseRef.current = 0;
      activeQueueTextRef.current = item.text;
      touchQueueItem(item.id);
      requestResume(item.id, item.resumeChar);
      showToast("info", `Loaded "${item.title}"`);
    },
    [
      setText,
      handleReaderLoadBook,
      touchQueueItem,
      requestResume,
      showToast,
    ],
  );

  const handleResumeFromSavedPosition = useCallback(() => {
    if (!pendingResume) return;
    const cur = text;
    if (!cur) {
      clearPendingResume();
      return;
    }
    const start = Math.min(Math.max(0, pendingResume.resumeChar), cur.length);
    const remainder = cur.slice(start);
    if (remainder.trim()) {
      activeResumeBaseRef.current = start;
      activeQueueTextRef.current = cur;
      speakText(remainder);
    }
    clearPendingResume();
  }, [pendingResume, text, speakText, clearPendingResume]);

  const handleRemoveQueueItem = useCallback(
    (id: string) => {
      if (id === activeQueueId) {
        setActiveQueueId(null);
        clearPendingResume();
      }
      removeQueueItem(id);
    },
    [activeQueueId, removeQueueItem, clearPendingResume],
  );

  const handleClearQueue = useCallback(() => {
    setActiveQueueId(null);
    clearPendingResume();
    clearQueue();
  }, [clearQueue, clearPendingResume]);

  const handleChapterChange = useCallback(
    (value: string) => {
      if (!currentBook) return;
      const idx = parseInt(value, 10);
      if (!Number.isFinite(idx)) return;
      loadChapter(currentBook, idx);
    },
    [currentBook, loadChapter],
  );

  const handlePrevChapter = useCallback(() => {
    if (!currentBook) return;
    loadChapter(currentBook, currentChapterIdx - 1);
  }, [currentBook, currentChapterIdx, loadChapter]);

  const handleNextChapter = useCallback(() => {
    if (!currentBook) return;
    loadChapter(currentBook, currentChapterIdx + 1);
  }, [currentBook, currentChapterIdx, loadChapter]);

  const handleCloseBook = useCallback(() => {
    setCurrentBook(null);
    setCurrentChapterIdx(0);
  }, []);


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

  const buildSegmentsJson = () =>
    JSON.stringify(
      {
        sessionStart: sessionStartDateRef.current?.toISOString() ?? null,
        segments: transcriptSegments.map((s) => ({
          text: s.text,
          start: s.startMs / 1000,
          end: s.endMs / 1000,
          ...(s.words && s.words.length
            ? {
                words: s.words.map((w) => ({
                  text: w.text,
                  start: w.startMs / 1000,
                  end: w.endMs / 1000,
                })),
              }
            : {}),
        })),
      },
      null,
      2,
    );

  // Flatten every segment's word list into a single absolute-ordered array
  // for karaoke-style per-word cue exports. Used by both .srt and .vtt
  // builders so the file structure stays consistent.
  const collectWords = (): Array<{
    text: string;
    startMs: number;
    endMs: number;
  }> =>
    transcriptSegments
      .flatMap((s) =>
        (s.words ?? []).map((w) => ({
          text: w.text.trim(),
          startMs: w.startMs,
          endMs: w.endMs,
        })),
      )
      .filter((w) => w.text.length > 0 && w.endMs > w.startMs)
      .sort((a, b) => a.startMs - b.startMs);

  const hasWords = transcriptSegments.some((s) => !!s.words?.length);

  const buildWordSrt = () =>
    collectWords()
      .map(
        (w, i) =>
          `${i + 1}\n${formatTimestamp(w.startMs, ",")} --> ${formatTimestamp(
            w.endMs,
            ",",
          )}\n${w.text.trim()}\n`,
      )
      .join("\n");

  const buildWordVtt = () =>
    "WEBVTT\n\n" +
    collectWords()
      .map(
        (w) =>
          `${formatTimestamp(w.startMs, ".")} --> ${formatTimestamp(
            w.endMs,
            ".",
          )}\n${w.text.trim()}\n`,
      )
      .join("\n");

  const downloadBlob = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Filename stem derived from the dictation start time so all four exports
  // for the same session share a consistent prefix. Falls back to "now" for
  // users who paste/type text without ever opening the mic.
  const exportFilename = (ext: string) => {
    const d = sessionStartDateRef.current ?? new Date();
    const stamp = d.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    return `speakit-transcript-${stamp}.${ext}`;
  };

  const requireSegments = (action: () => void) => {
    if (!transcriptSegments.length) {
      showToast("err", "No timestamped segments yet — dictate some text first.");
      return;
    }
    action();
  };

  const handleExportSrt = () =>
    requireSegments(() =>
      downloadBlob(buildSrt(), exportFilename("srt"), "application/x-subrip"),
    );
  const handleExportVtt = () =>
    requireSegments(() =>
      downloadBlob(buildVtt(), exportFilename("vtt"), "text/vtt"),
    );
  const handleExportJson = () =>
    requireSegments(() =>
      downloadBlob(buildSegmentsJson(), exportFilename("json"), "application/json"),
    );

  const requireWords = (action: () => void) => {
    if (!hasWords) {
      showToast(
        "err",
        "No word-level timing — enable AI dictation and re-record to get karaoke cues.",
      );
      return;
    }
    action();
  };

  const handleExportWordSrt = () =>
    requireWords(() =>
      downloadBlob(
        buildWordSrt(),
        exportFilename("words.srt"),
        "application/x-subrip",
      ),
    );
  const handleExportWordVtt = () =>
    requireWords(() =>
      downloadBlob(buildWordVtt(), exportFilename("words.vtt"), "text/vtt"),
    );

  const handleDownloadText = () => {
    downloadBlob(text, exportFilename("txt"), "text/plain");
  };

  // Inline segment edits ----------------------------------------------------
  // After any user-driven edit, regenerate the textarea body from the current
  // segments (single-space joined, matching handleTranscript) so exports and
  // playback stay in sync with the cues.
  const syncTextFromSegments = useCallback(
    (segs: Array<{ text: string; startMs: number; endMs: number }>) => {
      // Join EVERY segment (including any blanks) so derived outputs —
      // textarea, exports, jump-to-segment offsets — all agree on the
      // same canonical layout. Empty rows show as a leading/extra space
      // but stay addressable until the user explicitly deletes them.
      const joined = segs.map((s) => s.text).join(" ");
      confirmedTextRef.current = joined;
      setText(joined);
    },
    [setText],
  );

  const updateSegmentText = useCallback(
    (index: number, value: string) => {
      setTranscriptSegments((prev) => {
        if (index < 0 || index >= prev.length) return prev;
        const next = prev.slice();
        next[index] = { ...next[index], text: value };
        syncTextFromSegments(next);
        return next;
      });
    },
    [syncTextFromSegments],
  );

  // After a segment's bracket changes (start/end edit, split, etc.), reclamp
  // its per-word array into the new [startMs,endMs] window, drop any words
  // that no longer have a positive duration inside that window, and keep the
  // list sorted. Returns undefined when nothing remains so the property is
  // omitted from the segment instead of carrying an empty array.
  const reclampWords = (
    words: Array<{ text: string; startMs: number; endMs: number }> | undefined,
    startMs: number,
    endMs: number,
  ) => {
    if (!words?.length) return undefined;
    const out = words
      .map((w) => ({
        text: w.text,
        startMs: Math.max(startMs, Math.min(endMs, w.startMs)),
        endMs: Math.max(startMs, Math.min(endMs, w.endMs)),
      }))
      .filter((w) => w.text.trim().length > 0 && w.endMs > w.startMs)
      .sort((a, b) => a.startMs - b.startMs);
    return out.length ? out : undefined;
  };

  const updateSegmentStart = useCallback((index: number, ms: number) => {
    setTranscriptSegments((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      const cur = prev[index];
      // Clamp: don't cross the previous cue's end or this cue's own end.
      const minMs = index > 0 ? prev[index - 1].endMs : 0;
      const maxMs = Math.max(minMs, cur.endMs - 1);
      const clamped = Math.max(minMs, Math.min(ms, maxMs));
      if (clamped === cur.startMs) return prev;
      const next = prev.slice();
      const words = reclampWords(cur.words, clamped, cur.endMs);
      next[index] = {
        ...cur,
        startMs: clamped,
        ...(words ? { words } : { words: undefined }),
      };
      return next;
    });
  }, []);

  const updateSegmentEnd = useCallback((index: number, ms: number) => {
    setTranscriptSegments((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      const cur = prev[index];
      const minMs = cur.startMs + 1;
      const maxMs =
        index < prev.length - 1 ? prev[index + 1].startMs : Number.MAX_SAFE_INTEGER;
      const clamped = Math.max(minMs, Math.min(ms, maxMs));
      if (clamped === cur.endMs) return prev;
      const next = prev.slice();
      const words = reclampWords(cur.words, cur.startMs, clamped);
      next[index] = {
        ...cur,
        endMs: clamped,
        ...(words ? { words } : { words: undefined }),
      };
      // Also bump the rolling end-cursor so newly-dictated chunks line up
      // after the edited cue if it was the last one.
      if (index === prev.length - 1) lastSegmentEndMsRef.current = clamped;
      return next;
    });
  }, []);

  const deleteSegment = useCallback(
    (index: number) => {
      setTranscriptSegments((prev) => {
        if (index < 0 || index >= prev.length) return prev;
        const next = prev.slice();
        next.splice(index, 1);
        if (next.length === 0) lastSegmentEndMsRef.current = 0;
        else if (index >= next.length) {
          lastSegmentEndMsRef.current = next[next.length - 1].endMs;
        }
        syncTextFromSegments(next);
        return next;
      });
    },
    [syncTextFromSegments],
  );

  // Split a segment at the current cursor position. Time is split
  // proportionally to the character offset so each half lines up roughly
  // with the spoken duration of its words.
  const splitSegment = useCallback(
    (index: number, caret: number) => {
      setTranscriptSegments((prev) => {
        if (index < 0 || index >= prev.length) return prev;
        const cur = prev[index];
        const len = cur.text.length;
        const cut = Math.max(0, Math.min(caret, len));
        // Refuse degenerate splits — would create an empty cue.
        if (cut === 0 || cut === len) return prev;
        const left = cur.text.slice(0, cut).trimEnd();
        const right = cur.text.slice(cut).trimStart();
        if (!left || !right) return prev;
        const span = Math.max(1, cur.endMs - cur.startMs);
        const mid = cur.startMs + Math.round((span * cut) / Math.max(1, len));
        const safeMid = Math.max(cur.startMs + 1, Math.min(mid, cur.endMs - 1));
        // Distribute words by their own timing: anything ending at-or-before
        // the split point goes left; anything starting at-or-after goes right;
        // straddlers are dropped (rare and ambiguous).
        const leftWords = reclampWords(
          cur.words?.filter((w) => w.endMs <= safeMid),
          cur.startMs,
          safeMid,
        );
        const rightWords = reclampWords(
          cur.words?.filter((w) => w.startMs >= safeMid),
          safeMid,
          cur.endMs,
        );
        const next = prev.slice();
        next.splice(
          index,
          1,
          {
            text: left,
            startMs: cur.startMs,
            endMs: safeMid,
            ...(leftWords ? { words: leftWords } : {}),
          },
          {
            text: right,
            startMs: safeMid,
            endMs: cur.endMs,
            ...(rightWords ? { words: rightWords } : {}),
          },
        );
        syncTextFromSegments(next);
        return next;
      });
    },
    [syncTextFromSegments],
  );

  // Merge a row into the previous one. Concatenates text with a single space
  // (collapsing internal blanks) and stretches the timing to span both cues.
  // Word arrays are concatenated when both sides have them; if either side
  // lacks word timing the merged segment drops words entirely (mixing timed
  // and untimed words would produce misleading karaoke output).
  const mergeSegmentUp = useCallback(
    (index: number) => {
      setTranscriptSegments((prev) => {
        if (index <= 0 || index >= prev.length) return prev;
        const above = prev[index - 1];
        const cur = prev[index];
        const mergedWords =
          above.words?.length && cur.words?.length
            ? reclampWords(
                [...above.words, ...cur.words],
                above.startMs,
                cur.endMs,
              )
            : undefined;
        const merged = {
          text: `${above.text} ${cur.text}`.replace(/\s+/g, " ").trim(),
          startMs: above.startMs,
          endMs: cur.endMs,
          ...(mergedWords ? { words: mergedWords } : {}),
        };
        const next = prev.slice();
        next.splice(index - 1, 2, merged);
        if (index === prev.length - 1) lastSegmentEndMsRef.current = merged.endMs;
        syncTextFromSegments(next);
        return next;
      });
    },
    [syncTextFromSegments],
  );

  // Click a segment timestamp → focus the textarea and select that segment's
  // text. Offsets follow the same separator-rule as handleTranscript: each
  // finalized chunk is appended with a single space when the previous text
  // doesn't end in whitespace.
  const handleJumpToSegment = (index: number) => {
    const ta = textareaRef.current;
    if (!ta) return;
    let offset = 0;
    let segmentStart = 0;
    let segmentEnd = 0;
    for (let i = 0; i <= index; i++) {
      const seg = transcriptSegments[i];
      if (!seg) break;
      const sep = offset > 0 ? 1 : 0;
      offset += sep;
      const start = offset;
      offset += seg.text.length;
      if (i === index) {
        segmentStart = start;
        segmentEnd = offset;
      }
    }
    // Clamp to current text length in case the user edited the textarea.
    const max = ta.value.length;
    segmentStart = Math.min(segmentStart, max);
    segmentEnd = Math.min(segmentEnd, max);
    ta.focus();
    ta.setSelectionRange(segmentStart, segmentEnd);
    // Approximate scroll-into-view by line count.
    const linesBefore = ta.value.slice(0, segmentStart).split("\n").length;
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 24;
    ta.scrollTop = Math.max(0, (linesBefore - 2) * lineHeight);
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

        {/* Page-level CTA only fires when stored settings had a premium toggle
            on from a previous session before the integration was removed. The
            in-card notice (notice-ai-missing) is the primary explainer. */}
        {(aiVoice || aiDictation) && aiAvailable === false && (
          <div
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm flex items-start gap-3"
            data-testid="banner-ai-missing"
          >
            <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
            <div className="space-y-1.5 flex-1 min-w-0">
              <p className="font-semibold">
                Premium AI was enabled, but the OpenAI integration isn't set up on this server.
              </p>
              <p className="text-muted-foreground">
                Premium Play and high-accuracy dictation will fail until the integration is added. Switch back to the free engines to keep working.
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
          onLoadBook={handleReaderLoadBook}
          registerFetchUrl={registerReaderFetchUrl}
          aiUpgradeAnchorId="ai-upgrade-anchor"
        />

        {currentBook && (
          <div
            className="bg-card border rounded-2xl p-4 space-y-3"
            data-testid="book-navigator"
          >
            <div className="flex items-center gap-2 flex-wrap">
              <BookOpen className="w-4 h-4 text-primary shrink-0" />
              <span
                className="text-sm font-semibold truncate flex-1 min-w-0"
                title={currentBook.title}
                data-testid="book-title"
              >
                {currentBook.title}
              </span>
              <span className="text-xs text-muted-foreground font-mono">
                {currentChapterIdx + 1} / {currentBook.chapters.length}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleCloseBook}
                className="h-7 rounded-full text-xs"
                data-testid="book-close"
              >
                Close
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handlePrevChapter}
                disabled={currentChapterIdx <= 0}
                className="rounded-xl gap-1 h-9"
                data-testid="book-prev-chapter"
                aria-label="Previous chapter"
              >
                <ChevronLeft className="w-4 h-4" />
                Prev
              </Button>
              <div className="flex-1 min-w-0">
                <Select
                  value={String(currentChapterIdx)}
                  onValueChange={handleChapterChange}
                >
                  <SelectTrigger
                    className="h-9 rounded-xl"
                    data-testid="book-chapter-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {currentBook.chapters.map((ch, i) => (
                      <SelectItem
                        key={ch.id || i}
                        value={String(i)}
                        data-testid={`book-chapter-option-${i}`}
                      >
                        {i + 1}. {ch.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleNextChapter}
                disabled={currentChapterIdx >= currentBook.chapters.length - 1}
                className="rounded-xl gap-1 h-9"
                data-testid="book-next-chapter"
                aria-label="Next chapter"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Reading position is saved per book in your browser.
            </p>
          </div>
        )}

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
                  title={
                    aiAvailable === false
                      ? "Add the OpenAI integration to enable"
                      : "Use OpenAI Whisper for accurate transcription — works in Firefox & Safari"
                  }
                >
                  <Sparkles className="w-3 h-3 text-primary" />
                  <span>High-accuracy</span>
                  {aiAvailable === false ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex" data-testid="tooltip-ai-dictation-disabled">
                          <Switch
                            checked={false}
                            disabled
                            data-testid="switch-ai-dictation"
                            aria-label="High-accuracy dictation — unavailable"
                          />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>Add the OpenAI integration to enable</TooltipContent>
                    </Tooltip>
                  ) : (
                    <Switch
                      checked={aiDictation}
                      onCheckedChange={setAiDictation}
                      data-testid="switch-ai-dictation"
                    />
                  )}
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
              ref={textareaRef}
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

          {/* Transcript action toolbar — visible whenever there is text OR
              persisted segments, so a reload that restores cues without text
              still exposes Download/Segments/Clear. */}
          {(text || transcriptSegments.length > 0) && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <Button variant="ghost" size="sm" onClick={handleCopyTranscript} className="gap-1.5 rounded-full text-xs h-8" data-testid="button-copy-transcript">
                {transcriptCopied ? <Check className="w-3.5 h-3.5 text-primary" /> : <Copy className="w-3.5 h-3.5" />}
                {transcriptCopied ? "Copied" : "Copy"}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5 rounded-full text-xs h-8"
                    data-testid="button-download-menu"
                  >
                    <Download className="w-3.5 h-3.5" /> Download
                    <ChevronDown className="w-3 h-3 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel className="text-xs">Download as</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={handleDownloadText} data-testid="menuitem-download-txt">
                    <FileText className="w-3.5 h-3.5 mr-2" />
                    .txt
                    <span className="ml-auto text-[10px] text-muted-foreground">plain text</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleExportSrt}
                    disabled={transcriptSegments.length === 0}
                    data-testid="menuitem-download-srt"
                  >
                    <Clock className="w-3.5 h-3.5 mr-2" />
                    .srt
                    <span className="ml-auto text-[10px] text-muted-foreground">SubRip</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleExportVtt}
                    disabled={transcriptSegments.length === 0}
                    data-testid="menuitem-download-vtt"
                  >
                    <Clock className="w-3.5 h-3.5 mr-2" />
                    .vtt
                    <span className="ml-auto text-[10px] text-muted-foreground">WebVTT</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleExportJson}
                    disabled={transcriptSegments.length === 0}
                    data-testid="menuitem-download-json"
                  >
                    <Clock className="w-3.5 h-3.5 mr-2" />
                    .json
                    <span className="ml-auto text-[10px] text-muted-foreground">timestamps</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleExportWordSrt}
                    disabled={!hasWords}
                    data-testid="menuitem-download-words-srt"
                  >
                    <Clock className="w-3.5 h-3.5 mr-2" />
                    .srt (per-word)
                    <span className="ml-auto text-[10px] text-muted-foreground">karaoke</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleExportWordVtt}
                    disabled={!hasWords}
                    data-testid="menuitem-download-words-vtt"
                  >
                    <Clock className="w-3.5 h-3.5 mr-2" />
                    .vtt (per-word)
                    <span className="ml-auto text-[10px] text-muted-foreground">karaoke</span>
                  </DropdownMenuItem>
                  {transcriptSegments.length === 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel
                        className="text-[10px] font-normal text-muted-foreground whitespace-normal max-w-[220px] leading-snug"
                        data-testid="label-subtitle-empty"
                      >
                        Dictate to enable subtitle exports (.srt / .vtt / .json).
                      </DropdownMenuLabel>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              {transcriptSegments.length > 0 && (
                <Button
                  variant={showSegments ? "default" : "ghost"}
                  size="sm"
                  onClick={() => setShowSegments((v) => !v)}
                  className="gap-1.5 rounded-full text-xs h-8"
                  data-testid="button-toggle-segments"
                  aria-pressed={showSegments}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Segments ({transcriptSegments.length})
                </Button>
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

          {/* Segments view — inline-editable timestamped rows. Edit text or
              start/end inline. Press Enter inside the text input to split at
              the caret; Backspace at position 0 merges into the row above.
              Edits flow back into the textarea (and exports) and persist to
              localStorage via the existing transcriptSegments effect. */}
          {showSegments && transcriptSegments.length > 0 && (
            <div
              className="rounded-2xl border bg-card overflow-hidden"
              data-testid="segments-panel"
            >
              <div className="px-4 py-2.5 border-b text-xs font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Clock className="w-3.5 h-3.5" />
                Timestamped segments
                <span className="ml-auto font-mono text-[10px] normal-case tracking-normal text-muted-foreground/70">
                  edit inline · Enter splits · Backspace at start merges up
                </span>
              </div>
              <div className="max-h-96 overflow-y-auto divide-y">
                {transcriptSegments.map((seg, i) => (
                  <div
                    key={i}
                    className="px-3 py-2 hover:bg-muted/30 transition-colors flex flex-col sm:flex-row gap-2 sm:items-center"
                    data-testid={`segment-row-${i}`}
                  >
                    <div className="flex items-center gap-1 shrink-0">
                      <SegmentTimestampInput
                        value={seg.startMs}
                        onCommit={(ms) => updateSegmentStart(i, ms)}
                        testId={`segment-start-${i}`}
                        ariaLabel={`Segment ${i + 1} start time`}
                      />
                      <span className="text-muted-foreground text-xs">→</span>
                      <SegmentTimestampInput
                        value={seg.endMs}
                        onCommit={(ms) => updateSegmentEnd(i, ms)}
                        testId={`segment-end-${i}`}
                        ariaLabel={`Segment ${i + 1} end time`}
                      />
                    </div>
                    <Input
                      value={seg.text}
                      onChange={(e) => updateSegmentText(i, e.target.value)}
                      onKeyDown={(e) => {
                        const el = e.currentTarget;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const caret = el.selectionStart ?? el.value.length;
                          splitSegment(i, caret);
                        } else if (
                          e.key === "Backspace" &&
                          (el.selectionStart ?? 0) === 0 &&
                          (el.selectionEnd ?? 0) === 0 &&
                          i > 0
                        ) {
                          e.preventDefault();
                          mergeSegmentUp(i);
                        }
                      }}
                      className="h-7 flex-1 text-sm"
                      aria-label={`Segment ${i + 1} text`}
                      data-testid={`segment-text-${i}`}
                    />
                    <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-foreground"
                        onClick={() => handleJumpToSegment(i)}
                        title="Jump to this span in the transcript"
                        aria-label={`Jump to segment ${i + 1} in transcript`}
                        data-testid={`segment-jump-${i}`}
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          const el = document.querySelector<HTMLInputElement>(
                            `[data-testid="segment-text-${i}"]`,
                          );
                          const caret =
                            el?.selectionStart ?? Math.floor(seg.text.length / 2);
                          splitSegment(i, caret);
                        }}
                        title="Split at cursor (or midpoint)"
                        aria-label={`Split segment ${i + 1}`}
                        data-testid={`segment-split-${i}`}
                      >
                        <Scissors className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        onClick={() => deleteSegment(i)}
                        title="Delete segment"
                        aria-label={`Delete segment ${i + 1}`}
                        data-testid={`segment-delete-${i}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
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

          {pendingResume && text && (() => {
            const pct = Math.min(
              100,
              Math.round((pendingResume.resumeChar / Math.max(1, text.length)) * 100),
            );
            return (
              <div
                className="flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3"
                data-testid="banner-resume"
              >
                <div className="text-sm">
                  <span className="font-semibold">Resume where you left off</span>
                  <span className="ml-2 text-muted-foreground font-mono text-xs">
                    {pct}% in
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={handleResumeFromSavedPosition}
                    data-testid="button-resume-saved"
                  >
                    Resume
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={clearPendingResume}
                    data-testid="button-resume-dismiss"
                  >
                    Start over
                  </Button>
                </div>
              </div>
            );
          })()}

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
              {aiAvailable === false ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="mt-0.5 inline-flex" data-testid="tooltip-ai-voice-disabled">
                      <Switch
                        checked={false}
                        disabled
                        data-testid="switch-ai-voice"
                        aria-label="Premium voices (AI) — unavailable"
                      />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>Add the OpenAI integration to enable</TooltipContent>
                </Tooltip>
              ) : (
                <Switch
                  checked={aiVoice}
                  onCheckedChange={setAiVoice}
                  data-testid="switch-ai-voice"
                  className="mt-0.5"
                />
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Sparkles className="w-3.5 h-3.5 text-primary" />
                  Premium voices (AI)
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Natural-sounding OpenAI voices, MP3 download, and consistent quality across browsers. Uses your Replit AI credits.
                </p>
                {aiAvailable === false && (
                  <p
                    className="text-xs text-amber-700 dark:text-amber-400 mt-2 leading-relaxed"
                    data-testid="notice-ai-missing"
                  >
                    To enable, add the <strong>OpenAI integration</strong> in the Replit sidebar
                    (Tools → Integrations → OpenAI), then refresh this page.
                  </p>
                )}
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
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Subtitle &amp; transcript export</div>
                  <p className="text-sm text-muted-foreground">
                    Every dictated chunk is captured with start/end timestamps relative to the dictation start. Click <strong>Download</strong> above the textarea to export as <code className="bg-muted px-1 rounded">.txt</code>, <code className="bg-muted px-1 rounded">.srt</code> (SubRip — drop into Premiere, DaVinci, YouTube), <code className="bg-muted px-1 rounded">.vtt</code> (WebVTT — &lt;track&gt; in HTML5 video), or <code className="bg-muted px-1 rounded">.json</code> (machine-readable, seconds). Pauses don't count toward the timeline; clearing resets it.
                  </p>
                  <CodeBlock>{`# .srt
1
00:00:00,000 --> 00:00:02,500
Hello world.

# .vtt
WEBVTT

00:00:00.000 --> 00:00:02.500
Hello world.

# .json
{
  "sessionStart": "2024-01-01T12:00:00.000Z",
  "segments": [
    { "text": "Hello world.", "start": 0, "end": 2.5 }
  ]
}`}</CodeBlock>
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
  "timestamp": "2024-01-01T12:00:00.000Z",
  "stream": true
}`}</CodeBlock>
                  <p className="text-sm text-muted-foreground">
                    The <code className="bg-muted px-1 rounded">messages</code> array is OpenAI-compatible — point your webhook straight at an LLM, or unwrap and forward as needed. Replies are parsed with the same shapes as the home-page webhook (plain string, <code className="bg-muted px-1 rounded">{`{text}`}</code>, OpenAI / Anthropic responses).
                  </p>

                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground pt-2">Tool / function calling (agent loop)</div>
                  <p className="text-sm text-muted-foreground">
                    Return a <code className="bg-muted px-1 rounded">tool_calls</code> field on a non-streaming JSON reply and SpeakIt renders each call as a collapsible card inside the assistant bubble with its arguments and a textarea for the result. When the user submits the results, the page POSTs again with the tool outputs appended to <code className="bg-muted px-1 rounded">messages</code> as <code className="bg-muted px-1 rounded">role:&quot;tool&quot;</code> entries. The loop continues until your webhook returns a plain text reply with no further <code className="bg-muted px-1 rounded">tool_calls</code>.
                  </p>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">1. Webhook returns tool calls</div>
                  <CodeBlock>{`{
  "content": "Let me check the weather for you.",
  "tool_calls": [
    {
      "id": "call_abc",
      "type": "function",
      "function": {
        "name": "get_weather",
        "arguments": "{\\"city\\":\\"Paris\\",\\"unit\\":\\"C\\"}"
      }
    }
  ]
}`}</CodeBlock>
                  <p className="text-sm text-muted-foreground">
                    Top-level <code className="bg-muted px-1 rounded">tool_calls</code> works, and so does the OpenAI nested form (<code className="bg-muted px-1 rounded">choices[0].message.tool_calls</code>). <code className="bg-muted px-1 rounded">arguments</code> may be a JSON-string or a pre-parsed object — SpeakIt normalizes both. Tool calls are detected on non-streaming JSON replies; for the agent loop, return <code className="bg-muted px-1 rounded">application/json</code> instead of SSE.
                  </p>

                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">2. Page sends results back</div>
                  <CodeBlock>{`{
  "text": "(last user turn)",
  "messages": [
    { "role": "user", "content": "What's the weather in Paris?" },
    {
      "role": "assistant",
      "content": "Let me check the weather for you.",
      "tool_calls": [{
        "id": "call_abc",
        "type": "function",
        "function": { "name": "get_weather", "arguments": "{\\"city\\":\\"Paris\\"}" }
      }]
    },
    {
      "role": "tool",
      "tool_call_id": "call_abc",
      "name": "get_weather",
      "content": "{\\"temp\\":18,\\"unit\\":\\"C\\",\\"sky\\":\\"cloudy\\"}"
    }
  ]
}`}</CodeBlock>

                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">3. Final reply ends the loop</div>
                  <CodeBlock>{`{ "content": "It's 18 °C and cloudy in Paris right now." }`}</CodeBlock>
                  <p className="text-sm text-muted-foreground">
                    The reply has no <code className="bg-muted px-1 rounded">tool_calls</code> — the page renders it as a normal assistant bubble and (if Auto-speak is on) reads it aloud. Each round-trip is a single fetch, so you can return more <code className="bg-muted px-1 rounded">tool_calls</code> at any step to chain multiple actions.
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
                      <tr><td className="px-4 py-2.5 font-mono text-primary">Tool calling</td><td className="px-4 py-2.5 text-muted-foreground">Return <code className="bg-muted px-1 rounded">tool_calls</code> → collapsible cards inside the assistant bubble; submit results to continue the loop</td></tr>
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

        {/* Listening Queue Panel */}
        <QueuePanel
          queue={queue}
          activeId={activeQueueId}
          onSelect={handleSelectQueueItem}
          onRemove={handleRemoveQueueItem}
          onClear={handleClearQueue}
        />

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
