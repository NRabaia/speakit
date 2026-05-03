import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft,
  Bot,
  Check,
  Copy,
  Download,
  Loader2,
  Menu,
  MessageSquarePlus,
  Mic,
  MicOff,
  Pencil,
  Plus,
  Settings,
  Square,
  Trash2,
  User,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useTheme } from "@/components/ThemeProvider";
import { Moon, Sun } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, Wrench } from "lucide-react";
import {
  useConversation,
  type ChatMessage,
  type ToolCall,
} from "@/hooks/useConversation";
import { useRecognition } from "@/hooks/useRecognition";
import { useSpeech } from "@/hooks/useSpeech";

const STT_LANGUAGES = [
  { code: "en-US", name: "English (US)" },
  { code: "en-GB", name: "English (UK)" },
  { code: "es-ES", name: "Spanish (Spain)" },
  { code: "fr-FR", name: "French" },
  { code: "de-DE", name: "German" },
  { code: "it-IT", name: "Italian" },
  { code: "pt-BR", name: "Portuguese (Brazil)" },
  { code: "ja-JP", name: "Japanese" },
  { code: "ko-KR", name: "Korean" },
  { code: "zh-CN", name: "Chinese (Simplified)" },
  { code: "hi-IN", name: "Hindi" },
];

const SETTINGS_KEY = "speakit:settings:v1";
const CHAT_AUTOSPEAK_KEY = "speakit:chat:autospeak";

type StoredSettings = {
  webhookUrl?: string;
  language?: string;
};

function readSettings(): StoredSettings {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeSettings(patch: StoredSettings) {
  try {
    const cur = readSettings();
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...cur, ...patch }),
    );
  } catch {}
}

// Reuse the same response-extraction shape as Home.tsx
function getStringField(
  obj: Record<string, unknown>,
  key: string,
): string | null {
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
      for (const key of [
        "text",
        "response",
        "message",
        "reply",
        "content",
        "output",
      ] as const) {
        const direct = getStringField(obj, key);
        if (direct) return direct;
      }
      const choices = obj["choices"];
      if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
        const msg = (choices[0] as Record<string, unknown>)["message"];
        if (msg && typeof msg === "object") {
          const c = (msg as Record<string, unknown>)["content"];
          if (typeof c === "string") return c;
        }
      }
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
      // fall through
    }
  }
  return trimmed;
}

// Tool-call helpers ---------------------------------------------------------

// Normalize whatever shape a model emitted into our internal ToolCall list.
// Accepts both top-level `tool_calls` and the OpenAI nested shape under
// `choices[0].message.tool_calls`. Each entry must have a function name;
// missing ids are synthesized so the UI has a stable key to render against.
function parseToolCalls(parsed: unknown): ToolCall[] {
  if (!parsed || typeof parsed !== "object") return [];
  let raw: unknown = (parsed as Record<string, unknown>)["tool_calls"];
  if (!Array.isArray(raw)) {
    const choices = (parsed as Record<string, unknown>)["choices"];
    if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
      const msg = (choices[0] as Record<string, unknown>)["message"];
      if (msg && typeof msg === "object") {
        raw = (msg as Record<string, unknown>)["tool_calls"];
      }
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: ToolCall[] = [];
  let auto = 0;
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const r = t as Record<string, unknown>;
    const fnRaw = r["function"];
    const fn =
      fnRaw && typeof fnRaw === "object"
        ? (fnRaw as Record<string, unknown>)
        : r;
    const name = fn["name"];
    if (typeof name !== "string" || !name.trim()) continue;
    let args: string;
    const a = fn["arguments"];
    if (typeof a === "string") {
      args = a;
    } else if (a === undefined) {
      args = "{}";
    } else {
      try {
        args = JSON.stringify(a);
      } catch {
        args = "{}";
      }
    }
    const id =
      typeof r["id"] === "string" && r["id"]
        ? (r["id"] as string)
        : `call_${Date.now()}_${auto++}`;
    out.push({ id, name, arguments: args });
  }
  return out;
}

// Pull the text "content" portion out of a JSON response, ignoring tool_calls.
// Returns null when the body is not JSON or has no recognizable content field.
function extractContentField(parsed: unknown): string | null {
  if (typeof parsed === "string") return parsed;
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  for (const key of [
    "text",
    "response",
    "message",
    "reply",
    "content",
    "output",
  ] as const) {
    const v = obj[key];
    if (typeof v === "string") return v;
  }
  const choices = obj["choices"];
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const msg = (choices[0] as Record<string, unknown>)["message"];
    if (msg && typeof msg === "object") {
      const c = (msg as Record<string, unknown>)["content"];
      if (typeof c === "string") return c;
    }
  }
  return null;
}

// Convert internal messages into the OpenAI-compatible `messages` array.
// Assistant turns may carry `tool_calls`; tool-role turns expand to
// `{role:"tool", tool_call_id, name, content}` so the model can see the
// function output in the next turn.
function serializeMessages(
  list: ChatMessage[],
): Array<Record<string, unknown>> {
  return list.map((m) => {
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.toolCallId ?? "",
        name: m.toolName ?? "",
        content: m.content,
      };
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.arguments },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });
}

// Streaming helpers ---------------------------------------------------------

const SSE_DONE = Symbol("sse-done");
type StreamText = string | typeof SSE_DONE | null;

// Pull a text delta out of a JSON object emitted by a streaming endpoint.
// Supports OpenAI-style {choices:[{delta:{content}}]}, Anthropic-style
// {delta:{text}}, and plain {text|content|response|...} shapes.
function extractDeltaText(j: unknown): string | null {
  if (typeof j === "string") return j;
  if (!j || typeof j !== "object") return null;
  const obj = j as Record<string, unknown>;
  const choices = obj["choices"];
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const c0 = choices[0] as Record<string, unknown>;
    const delta = c0["delta"];
    if (delta && typeof delta === "object") {
      const dc = (delta as Record<string, unknown>)["content"];
      if (typeof dc === "string") return dc;
    }
    const msg = c0["message"];
    if (msg && typeof msg === "object") {
      const mc = (msg as Record<string, unknown>)["content"];
      if (typeof mc === "string") return mc;
    }
  }
  const delta = obj["delta"];
  if (delta && typeof delta === "object") {
    const dt = (delta as Record<string, unknown>)["text"];
    if (typeof dt === "string") return dt;
  }
  for (const k of [
    "delta",
    "text",
    "content",
    "response",
    "message",
    "reply",
    "output",
    "token",
    "chunk",
  ] as const) {
    const v = obj[k];
    if (typeof v === "string") return v;
  }
  return null;
}

// Parse a single SSE event block (one or more lines, with `data:` prefixes).
function parseSseEvent(ev: string): StreamText {
  const lines = ev.split(/\r?\n/);
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    } else if (line.startsWith("data: ")) {
      dataLines.push(line.slice(6));
    }
  }
  if (dataLines.length === 0) return null;
  const data = dataLines.join("\n");
  if (!data) return null;
  if (data === "[DONE]") return SSE_DONE;
  if (data.startsWith("{") || data.startsWith("[")) {
    try {
      return extractDeltaText(JSON.parse(data));
    } catch {
      // not JSON — treat as plain text
    }
  }
  return data;
}

// Parse one NDJSON line, falling back to raw text if not JSON.
function parseStreamLine(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const v = extractDeltaText(JSON.parse(t));
      return v;
    } catch {
      return t;
    }
  }
  return t;
}

// Return the index AFTER the last sentence-ending punctuation that is
// followed by whitespace, or 0 if no usable break exists. Used by the
// streaming sentence splitter so we only enqueue complete sentences.
function lastSentenceBreak(buf: string): number {
  let cut = 0;
  for (let i = 0; i < buf.length - 1; i++) {
    const c = buf[i];
    if (c === "." || c === "!" || c === "?" || c === "…" || c === "\n") {
      const n = buf[i + 1];
      if (n === " " || n === "\n" || n === "\t" || n === "\r") cut = i + 1;
    }
  }
  return cut;
}

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Status = "idle" | "listening" | "thinking" | "speaking";

export default function Chat() {
  const stored = readSettings();
  const { theme, setTheme } = useTheme();
  const conv = useConversation();

  const [globalWebhookUrl, setGlobalWebhookUrl] = useState(
    stored.webhookUrl ?? "",
  );
  const [language, setLanguage] = useState(stored.language ?? "en-US");
  // Per-thread webhook overrides the global one when set; falls back to the
  // shared "Home page" webhook so existing single-thread users see no change.
  const webhookUrl = conv.activeThread?.webhookUrl?.trim()
    ? conv.activeThread.webhookUrl.trim()
    : globalWebhookUrl;
  const [threadWebhookDraft, setThreadWebhookDraft] = useState("");
  useEffect(() => {
    setThreadWebhookDraft(conv.activeThread?.webhookUrl ?? "");
  }, [conv.activeThread?.id, conv.activeThread?.webhookUrl]);

  // Sidebar + rename/delete dialogs
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(CHAT_AUTOSPEAK_KEY);
      return v == null ? true : v === "1";
    } catch {
      return true;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [interim, setInterim] = useState("");
  const [thinking, setThinking] = useState(false);
  const [copied, setCopied] = useState(false);

  // Persist global webhook+lang into the shared settings store. The
  // per-thread webhook is persisted by useConversation directly.
  useEffect(() => {
    writeSettings({ webhookUrl: globalWebhookUrl, language });
  }, [globalWebhookUrl, language]);
  useEffect(() => {
    try {
      localStorage.setItem(CHAT_AUTOSPEAK_KEY, autoSpeak ? "1" : "0");
    } catch {}
  }, [autoSpeak]);

  // TTS engine — only used for chat replies. We don't render the textarea.
  const {
    speakText,
    enqueueSpeech,
    stop: stopSpeak,
    isPlaying: isSpeaking,
    isSupported: ttsSupported,
  } = useSpeech();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Re-scroll on every content change so streamed bubbles stay in view.
  const lastContent = conv.messages[conv.messages.length - 1]?.content ?? "";
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [conv.messages.length, thinking, lastContent]);

  const sendToWebhook = useCallback(
    async (
      next: ChatMessage[],
      userText: string,
      originThreadId: string,
    ) => {
      const url = webhookUrl.trim();
      if (!url) {
        setError(
          "No webhook configured — set one on the home page first.",
        );
        return;
      }
      setError(null);
      setThinking(true);
      try {
        const payload = {
          text: userText,
          messages: serializeMessages(next),
          timestamp: new Date().toISOString(),
          stream: true,
        };
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream, application/x-ndjson, */*",
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const isSse = ct.includes("text/event-stream");
        const isNdjson =
          ct.includes("application/x-ndjson") ||
          ct.includes("application/ndjson") ||
          ct.includes("application/jsonl");
        const isPlainStream =
          ct.includes("text/plain") || ct.startsWith("text/");
        const canStream = !!res.body && (isSse || isNdjson || isPlainStream);

        if (!canStream) {
          // Buffered fallback for non-streaming endpoints — preserves
          // the existing behaviour for any webhook returning JSON, and
          // additionally surfaces any `tool_calls` field as collapsible
          // cards inside the assistant bubble. When tool calls are
          // present we don't auto-speak: the page waits for the user
          // to submit results before resuming the request loop.
          const body = await res.text();
          let parsed: unknown = null;
          const trimmedBody = body.trim();
          if (trimmedBody.startsWith("{") || trimmedBody.startsWith("[")) {
            try {
              parsed = JSON.parse(trimmedBody);
            } catch {
              parsed = null;
            }
          }
          const toolCalls = parseToolCalls(parsed);
          if (toolCalls.length > 0) {
            const content =
              extractContentField(parsed)?.trim() ?? "";
            conv.addAssistantWithToolsTo(
              originThreadId,
              content,
              toolCalls,
            );
            return;
          }
          const speakable = extractSpeakableText(body) || "(empty response)";
          conv.addAssistantTo(originThreadId, speakable);
          if (autoSpeak && ttsSupported) speakText(speakable);
          return;
        }

        // Anchor the pending bubble to the thread that issued the request,
        // not whichever thread happens to be active when the first chunk
        // arrives — otherwise switching threads mid-stream would orphan the
        // reply.
        const assistantId = conv.addAssistantPendingTo(originThreadId);
        const targetThreadId = originThreadId;
        let fullText = "";
        let speakBuf = "";
        let spinnerDropped = false;

        const appendText = (chunk: string) => {
          if (!chunk) return;
          // Keep the typing dots until real text arrives, then swap to
          // the streaming bubble so the user never sees an empty card.
          if (!spinnerDropped) {
            setThinking(false);
            spinnerDropped = true;
          }
          fullText += chunk;
          conv.updateAssistantIn(targetThreadId, assistantId, fullText);
          if (autoSpeak && ttsSupported) {
            speakBuf += chunk;
            const cut = lastSentenceBreak(speakBuf);
            if (cut > 0) {
              const ready = speakBuf.slice(0, cut).trim();
              if (ready) enqueueSpeech(ready);
              speakBuf = speakBuf.slice(cut);
            }
          }
        };

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let done = false;
        while (!done) {
          const { value, done: rdDone } = await reader.read();
          if (rdDone) break;
          buf += decoder.decode(value, { stream: true });
          if (isSse) {
            const events = buf.split(/\r?\n\r?\n/);
            buf = events.pop() ?? "";
            for (const ev of events) {
              const t = parseSseEvent(ev);
              if (t === SSE_DONE) {
                done = true;
                break;
              }
              if (t) appendText(t);
            }
          } else if (isNdjson) {
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? "";
            for (const line of lines) {
              const t = parseStreamLine(line);
              if (t) appendText(t);
            }
          } else {
            appendText(buf);
            buf = "";
          }
        }
        // Flush trailing buffer
        if (!done && buf) {
          if (isSse) {
            const t = parseSseEvent(buf);
            if (t && t !== SSE_DONE) appendText(t);
          } else if (isNdjson) {
            const t = parseStreamLine(buf);
            if (t) appendText(t);
          } else {
            appendText(buf);
          }
        }
        // Speak whatever didn't end on a sentence boundary
        if (autoSpeak && ttsSupported && speakBuf.trim()) {
          enqueueSpeech(speakBuf.trim());
        }
        if (!fullText.trim()) {
          conv.updateAssistantIn(
            targetThreadId,
            assistantId,
            "(empty response)",
          );
        }
        if (!spinnerDropped) setThinking(false);
      } catch (e) {
        const msg =
          e instanceof Error ? e.message : "Webhook request failed";
        setError(msg);
      } finally {
        setThinking(false);
      }
    },
    [webhookUrl, conv, autoSpeak, ttsSupported, speakText, enqueueSpeech],
  );

  // Drafts for in-progress tool results, keyed by `${messageId}:${callId}`.
  // Lives in component state so each card has its own controlled textarea
  // without spilling unfinished input back into persistent storage.
  const [toolDrafts, setToolDrafts] = useState<Record<string, string>>({});
  const setToolDraft = useCallback((key: string, value: string) => {
    setToolDrafts((d) => ({ ...d, [key]: value }));
  }, []);

  // After the user fills in a result for every tool call on an assistant
  // message, this callback writes the results into the thread as tool-role
  // messages and re-fires the webhook. The model's reply may itself contain
  // more tool_calls, so the loop continues naturally — sendToWebhook is
  // re-entered with the freshly-extended message list.
  const submitToolResults = useCallback(
    (assistantMessageId: string) => {
      const thread = conv.threads.find((t) =>
        t.messages.some((m) => m.id === assistantMessageId),
      );
      if (!thread) return;
      const assistant = thread.messages.find(
        (m) => m.id === assistantMessageId,
      );
      if (!assistant || !assistant.toolCalls?.length) return;

      const filled: Array<{ call: ToolCall; result: string }> = [];
      for (const c of assistant.toolCalls) {
        if (c.result !== undefined) {
          filled.push({ call: c, result: c.result });
          continue;
        }
        const draft = toolDrafts[`${assistant.id}:${c.id}`] ?? "";
        if (!draft.trim()) {
          setError(
            `Provide a result for "${c.name}" before sending back to the assistant.`,
          );
          return;
        }
        filled.push({ call: c, result: draft });
      }
      setError(null);

      // Persist the user-supplied results onto the assistant card so the
      // textareas swap to a read-only view, then append one tool-role
      // message per call (in the original order) so the next webhook turn
      // sees a valid OpenAI tool-call sequence.
      const appended: ChatMessage[] = [];
      for (const { call, result } of filled) {
        if (call.result === undefined) {
          conv.setToolResultIn(thread.id, assistant.id, call.id, result);
        }
        const msg = conv.addToolResultTo(
          thread.id,
          call.id,
          call.name,
          result,
        );
        appended.push(msg);
      }

      // Drop any drafts we just consumed.
      setToolDrafts((d) => {
        const cp = { ...d };
        for (const { call } of filled) delete cp[`${assistant.id}:${call.id}`];
        return cp;
      });

      // Build the fresh transcript: existing messages (with tool_calls
      // already attached on the assistant turn via setToolResultIn) plus
      // the just-appended tool-role results.
      const updated = thread.messages.map((m) => {
        if (m.id !== assistant.id) return m;
        return {
          ...m,
          toolCalls: m.toolCalls?.map((c) => {
            const f = filled.find((x) => x.call.id === c.id);
            return f && c.result === undefined ? { ...c, result: f.result } : c;
          }),
        };
      });
      const next = [...updated, ...appended];
      const lastUser = [...next].reverse().find((m) => m.role === "user");
      void sendToWebhook(next, lastUser?.content ?? "", thread.id);
    },
    [conv, toolDrafts, sendToWebhook],
  );

  // Refs let recognition callbacks read the latest "busy" state without
  // re-subscribing the recognizer on every render.
  const busyRef = useRef(false);
  const stopMicRef = useRef<(() => void) | null>(null);

  // Dictation: route final transcripts straight into the conversation.
  const handleTranscript = useCallback(
    (text: string, isFinal: boolean) => {
      if (isFinal) setInterim("");
      else setInterim(text);
    },
    [],
  );
  const handleFinal = useCallback(
    (chunk: string) => {
      const trimmed = chunk.trim();
      if (!trimmed) return;
      // Drop finals that arrive while a request is already in flight or
      // while TTS is speaking — without this the recognizer can pick up
      // the synthesized assistant voice and fire overlapping webhook
      // requests, corrupting the conversation history.
      if (busyRef.current) return;
      // Stop the mic while we're thinking/speaking so the assistant's own
      // audio doesn't get transcribed back as the next user turn.
      stopMicRef.current?.();
      const result = conv.addUser(trimmed);
      if (!result) return;
      const next = [...conv.messages, result.msg];
      void sendToWebhook(next, trimmed, result.threadId);
    },
    [conv, sendToWebhook],
  );

  const {
    status: recStatus,
    toggle: toggleMic,
    stop: stopMic,
  } = useRecognition({
    onTranscript: handleTranscript,
    onFinalTranscript: handleFinal,
    language,
  });
  const isListening = recStatus === "listening";
  const micUnsupported = recStatus === "unsupported";

  useEffect(() => {
    stopMicRef.current = stopMic;
  }, [stopMic]);
  useEffect(() => {
    busyRef.current = thinking || isSpeaking;
  }, [thinking, isSpeaking]);

  // Speaking takes precedence over listening — when TTS is playing the
  // mic should appear inactive in the UI even if the recognizer hasn't
  // finished tearing down yet.
  const status: Status = isSpeaking
    ? "speaking"
    : thinking
    ? "thinking"
    : isListening
    ? "listening"
    : "idle";

  const handleStop = useCallback(() => {
    stopMic();
    stopSpeak();
  }, [stopMic, stopSpeak]);

  const handleCopyAll = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(conv.exportPlain());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copy failed — clipboard access denied");
    }
  }, [conv]);

  const handleExportJson = useCallback(() => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadBlob(
      conv.exportJson(),
      `speakit-chat-${stamp}.json`,
      "application/json",
    );
  }, [conv]);
  const handleExportMd = useCallback(() => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadBlob(
      conv.exportMarkdown(),
      `speakit-chat-${stamp}.md`,
      "text/markdown",
    );
  }, [conv]);

  const empty = conv.hydrated && conv.messages.length === 0;

  const statusLabel = useMemo(() => {
    switch (status) {
      case "listening":
        return "Listening…";
      case "thinking":
        return "Thinking…";
      case "speaking":
        return "Speaking…";
      default:
        return webhookUrl
          ? "Tap the mic and speak"
          : "Set a webhook on the home page to get started";
    }
  }, [status, webhookUrl]);

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 p-4">
          <div className="flex items-center gap-2 min-w-0">
            <Link href="/">
              <Button
                variant="ghost"
                size="icon"
                className="rounded-full shrink-0"
                data-testid="chat-back"
              >
                <ArrowLeft className="w-5 h-5" />
              </Button>
            </Link>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen(true)}
              className="rounded-full shrink-0"
              data-testid="chat-threads-open"
              title="Conversations"
            >
              <Menu className="w-5 h-5" />
            </Button>
            <div className="min-w-0">
              <h1
                className="text-lg font-semibold tracking-tight truncate"
                data-testid="chat-thread-title"
              >
                {conv.activeThread?.title ?? "Chat Mode"}
              </h1>
              <p className="text-xs text-muted-foreground font-mono truncate">
                {statusLabel}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAutoSpeak((v) => !v)}
              className="gap-1.5 rounded-full text-xs h-8"
              data-testid="chat-toggle-autospeak"
              title={autoSpeak ? "Auto-speak on" : "Auto-speak off"}
            >
              {autoSpeak ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4 text-muted-foreground" />
              )}
              <span className="hidden sm:inline">
                {autoSpeak ? "Speak" : "Muted"}
              </span>
            </Button>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-full"
                  data-testid="chat-settings"
                >
                  <Settings className="w-4 h-4" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 space-y-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Language
                  </label>
                  <Select value={language} onValueChange={setLanguage}>
                    <SelectTrigger
                      className="h-9 rounded-xl"
                      data-testid="chat-language"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STT_LANGUAGES.map((l) => (
                        <SelectItem key={l.code} value={l.code}>
                          {l.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Webhook for this conversation
                  </label>
                  <Input
                    placeholder={
                      globalWebhookUrl
                        ? `Default: ${globalWebhookUrl}`
                        : "https://your-endpoint.com/hook"
                    }
                    value={threadWebhookDraft}
                    onChange={(e) => setThreadWebhookDraft(e.target.value)}
                    onBlur={() => {
                      const next = threadWebhookDraft.trim();
                      const cur =
                        conv.activeThread?.webhookUrl?.trim() ?? "";
                      if (next === cur) return;
                      // Auto-create a thread if the user is configuring a
                      // webhook before any conversation exists, so the
                      // override has somewhere to live.
                      const id =
                        conv.activeThread?.id ?? conv.newThread();
                      conv.setThreadWebhook(id, next || null);
                    }}
                    className="font-mono text-xs h-9 rounded-xl"
                    data-testid="chat-thread-webhook"
                  />
                  <p className="text-xs text-muted-foreground">
                    Leave blank to use the default webhook from the home page.
                  </p>
                  <Link href="/">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full rounded-xl"
                    >
                      Edit default on home page
                    </Button>
                  </Link>
                </div>
                <label className="flex items-center justify-between gap-3 pt-2 border-t cursor-pointer">
                  <span className="text-xs text-muted-foreground">
                    Auto-speak replies
                  </span>
                  <Switch
                    checked={autoSpeak}
                    onCheckedChange={setAutoSpeak}
                  />
                </label>
              </PopoverContent>
            </Popover>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="rounded-full"
              data-testid="chat-theme-toggle"
            >
              {theme === "dark" ? (
                <Sun className="w-5 h-5" />
              ) : (
                <Moon className="w-5 h-5" />
              )}
            </Button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="max-w-3xl mx-auto px-4 pb-3 flex items-center gap-1.5 flex-wrap">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleCopyAll}
            disabled={empty}
            className="gap-1.5 rounded-full text-xs h-8"
            data-testid="chat-copy-all"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-primary" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleExportJson}
            disabled={empty}
            className="gap-1.5 rounded-full text-xs h-8"
            data-testid="chat-export-json"
          >
            <Download className="w-3.5 h-3.5" /> JSON
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleExportMd}
            disabled={empty}
            className="gap-1.5 rounded-full text-xs h-8"
            data-testid="chat-export-md"
          >
            <Download className="w-3.5 h-3.5" /> Markdown
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setError(null);
              conv.newThread();
            }}
            className="gap-1.5 rounded-full text-xs h-8 ml-auto"
            data-testid="chat-new-thread"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" /> New
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              conv.clear();
              setError(null);
            }}
            disabled={empty}
            className="gap-1.5 rounded-full text-xs h-8 text-muted-foreground hover:text-destructive"
            data-testid="chat-clear"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </Button>
        </div>
      </header>

      {/* Threads sidebar */}
      <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <SheetTrigger asChild>
          <span className="hidden" />
        </SheetTrigger>
        <SheetContent
          side="left"
          className="w-80 p-0 flex flex-col"
          data-testid="chat-threads-sheet"
        >
          <SheetHeader className="p-4 border-b">
            <SheetTitle className="text-base">Conversations</SheetTitle>
          </SheetHeader>
          <div className="p-3 border-b">
            <Button
              variant="default"
              size="sm"
              className="w-full gap-1.5 rounded-xl"
              onClick={() => {
                conv.newThread();
                setSidebarOpen(false);
                setError(null);
              }}
              data-testid="chat-thread-new"
            >
              <Plus className="w-4 h-4" /> New conversation
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {conv.threads.length === 0 && (
              <p className="text-xs text-muted-foreground text-center px-3 py-6">
                No conversations yet — start dictating or hit “New”.
              </p>
            )}
            {[...conv.threads]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((t) => {
                const active = t.id === conv.activeThreadId;
                const lastUser = [...t.messages]
                  .reverse()
                  .find((m) => m.role === "user");
                return (
                  <div
                    key={t.id}
                    className={`group rounded-xl px-3 py-2 mb-1 cursor-pointer flex items-start gap-2 ${
                      active
                        ? "bg-primary/10 text-foreground"
                        : "hover:bg-muted/60"
                    }`}
                    onClick={() => {
                      conv.selectThread(t.id);
                      setSidebarOpen(false);
                    }}
                    data-testid={`chat-thread-row-${t.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">
                        {t.title}
                      </div>
                      <div className="text-xs text-muted-foreground truncate">
                        {lastUser?.content ?? "No messages yet"}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 rounded-lg"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenameTargetId(t.id);
                          setRenameDraft(t.title);
                          setRenameOpen(true);
                        }}
                        data-testid={`chat-thread-rename-${t.id}`}
                        title="Rename"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 rounded-lg text-muted-foreground hover:text-destructive"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTargetId(t.id);
                        }}
                        data-testid={`chat-thread-delete-${t.id}`}
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
          </div>
        </SheetContent>
      </Sheet>

      {/* Rename dialog */}
      <AlertDialog open={renameOpen} onOpenChange={setRenameOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rename conversation</AlertDialogTitle>
            <AlertDialogDescription>
              Give this thread a name you'll recognise later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && renameDraft.trim() && renameTargetId) {
                conv.renameThread(renameTargetId, renameDraft);
                setRenameOpen(false);
              }
            }}
            placeholder="Conversation name"
            autoFocus
            data-testid="chat-rename-input"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (renameTargetId && renameDraft.trim()) {
                  conv.renameThread(renameTargetId, renameDraft);
                }
              }}
              data-testid="chat-rename-confirm"
            >
              Save
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirmation */}
      <AlertDialog
        open={deleteTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTargetId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              The messages in this thread will be removed from your browser.
              This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deleteTargetId) conv.deleteThread(deleteTargetId);
                setDeleteTargetId(null);
              }}
              data-testid="chat-delete-confirm"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Messages */}
      <main
        ref={scrollRef}
        className="flex-1 overflow-y-auto"
        data-testid="chat-feed"
      >
        <div className="max-w-3xl mx-auto px-4 py-6 pb-40 space-y-4">
          {empty && (
            <div
              className="text-center py-16 space-y-3"
              data-testid="chat-empty"
            >
              <div className="mx-auto w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center">
                <Bot className="w-7 h-7 text-primary" />
              </div>
              <h2 className="text-xl font-semibold">
                Voice assistant chat
              </h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Tap the mic and speak — your message is sent to the
                configured webhook with the full conversation history, and
                the reply is read back aloud.
              </p>
              {!webhookUrl && (
                <Link href="/">
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full mt-2"
                    data-testid="chat-empty-configure"
                  >
                    Configure webhook
                  </Button>
                </Link>
              )}
            </div>
          )}

          {conv.messages.map((m) => {
            if (m.role === "tool") {
              return (
                <div
                  key={m.id}
                  className="flex gap-2 justify-start"
                  data-testid="chat-msg-tool"
                >
                  <div className="shrink-0 w-7 h-7 rounded-full bg-amber-500/10 flex items-center justify-center">
                    <Wrench className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div className="max-w-[80%] rounded-2xl rounded-bl-sm border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 px-4 py-2 text-xs">
                    <div className="font-mono text-amber-700 dark:text-amber-400">
                      tool · {m.toolName ?? "result"}
                    </div>
                    <div className="mt-1 whitespace-pre-wrap text-foreground/80 font-mono">
                      {m.content}
                    </div>
                  </div>
                </div>
              );
            }
            const hasToolCalls =
              m.role === "assistant" && !!m.toolCalls && m.toolCalls.length > 0;
            const allCallsAnswered =
              hasToolCalls &&
              m.toolCalls!.every((c) => c.result !== undefined);
            return (
              <div
                key={m.id}
                className={`flex gap-2 ${
                  m.role === "user" ? "justify-end" : "justify-start"
                }`}
                data-testid={`chat-msg-${m.role}`}
              >
                {m.role === "assistant" && (
                  <div className="shrink-0 w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
                    <Bot className="w-4 h-4 text-primary" />
                  </div>
                )}
                <div
                  className={`flex flex-col gap-2 max-w-[80%] ${
                    m.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  {(m.content || !hasToolCalls) && (
                    <div
                      className={`px-4 py-2.5 rounded-2xl whitespace-pre-wrap text-sm leading-relaxed shadow-sm ${
                        m.role === "user"
                          ? "bg-primary text-primary-foreground rounded-br-sm"
                          : "bg-card border rounded-bl-sm"
                      }`}
                    >
                      {m.content || (hasToolCalls ? "" : "")}
                    </div>
                  )}
                  {hasToolCalls && (
                    <div
                      className="w-full space-y-2"
                      data-testid={`chat-tool-calls-${m.id}`}
                    >
                      {m.toolCalls!.map((c) => {
                        const draftKey = `${m.id}:${c.id}`;
                        const isDone = c.result !== undefined;
                        return (
                          <Collapsible
                            key={c.id}
                            defaultOpen={!isDone}
                            data-testid={`chat-tool-call-${c.id}`}
                          >
                            <div className="rounded-xl border bg-card overflow-hidden">
                              <CollapsibleTrigger asChild>
                                <button
                                  type="button"
                                  className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/50"
                                >
                                  <Wrench className="w-3.5 h-3.5 text-primary shrink-0" />
                                  <span className="font-mono text-xs font-semibold truncate">
                                    {c.name}
                                  </span>
                                  <Badge
                                    variant={isDone ? "secondary" : "default"}
                                    className="ml-auto text-[10px] h-5"
                                  >
                                    {isDone ? "Result sent" : "Pending"}
                                  </Badge>
                                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                </button>
                              </CollapsibleTrigger>
                              <CollapsibleContent className="px-3 pb-3 space-y-2 border-t">
                                <div className="space-y-1 pt-2">
                                  <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                                    Arguments
                                  </div>
                                  <pre className="text-xs font-mono bg-muted/50 rounded-md p-2 overflow-x-auto whitespace-pre-wrap break-words">
                                    {(() => {
                                      try {
                                        return JSON.stringify(
                                          JSON.parse(c.arguments),
                                          null,
                                          2,
                                        );
                                      } catch {
                                        return c.arguments || "{}";
                                      }
                                    })()}
                                  </pre>
                                </div>
                                <div className="space-y-1">
                                  <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                                    Result
                                  </div>
                                  {isDone ? (
                                    <pre className="text-xs font-mono bg-muted/50 rounded-md p-2 overflow-x-auto whitespace-pre-wrap break-words">
                                      {c.result}
                                    </pre>
                                  ) : (
                                    <Textarea
                                      value={toolDrafts[draftKey] ?? ""}
                                      onChange={(e) =>
                                        setToolDraft(draftKey, e.target.value)
                                      }
                                      placeholder='Paste the tool output (plain text or JSON), e.g. {"temp":72,"unit":"F"}'
                                      className="min-h-[72px] text-xs font-mono"
                                      data-testid={`chat-tool-input-${c.id}`}
                                    />
                                  )}
                                </div>
                              </CollapsibleContent>
                            </div>
                          </Collapsible>
                        );
                      })}
                      {!allCallsAnswered && (
                        <Button
                          size="sm"
                          onClick={() => submitToolResults(m.id)}
                          className="rounded-full gap-1.5"
                          disabled={thinking}
                          data-testid={`chat-tool-submit-${m.id}`}
                        >
                          <Wrench className="w-3.5 h-3.5" />
                          Send results to assistant
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {m.role === "user" && (
                  <div className="shrink-0 w-7 h-7 rounded-full bg-muted flex items-center justify-center">
                    <User className="w-4 h-4 text-muted-foreground" />
                  </div>
                )}
              </div>
            );
          })}

          {thinking && (
            <div
              className="flex gap-2 justify-start"
              data-testid="chat-thinking"
            >
              <div className="shrink-0 w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
                <Bot className="w-4 h-4 text-primary" />
              </div>
              <div className="px-4 py-3 rounded-2xl bg-card border rounded-bl-sm flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce" />
                <span
                  className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce"
                  style={{ animationDelay: "120ms" }}
                />
                <span
                  className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce"
                  style={{ animationDelay: "240ms" }}
                />
              </div>
            </div>
          )}

          {isListening && interim && (
            <div className="flex justify-end">
              <div className="px-4 py-2.5 rounded-2xl max-w-[80%] text-sm leading-relaxed bg-primary/20 text-primary-foreground/80 italic">
                {interim}…
              </div>
            </div>
          )}

          {error && (
            <div
              className="text-xs text-destructive text-center font-mono px-4 py-2 rounded-lg bg-destructive/10"
              data-testid="chat-error"
            >
              {error}
            </div>
          )}
        </div>
      </main>

      {/* Composer */}
      <div className="fixed bottom-0 inset-x-0 border-t bg-background/95 backdrop-blur">
        <div className="max-w-3xl mx-auto p-4 flex items-center justify-center gap-3">
          {micUnsupported ? (
            <p className="text-xs text-muted-foreground text-center">
              Your browser does not support voice input. Try Chrome, Edge,
              or Safari.
            </p>
          ) : (
            <>
              <Button
                size="lg"
                onClick={toggleMic}
                disabled={thinking}
                className={`h-16 w-16 rounded-full shadow-lg transition-transform ${
                  isListening
                    ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground shadow-destructive/20 scale-105"
                    : "shadow-primary/20 hover:scale-105"
                }`}
                data-testid="chat-mic"
              >
                {isListening ? (
                  <MicOff className="w-7 h-7" />
                ) : thinking ? (
                  <Loader2 className="w-7 h-7 animate-spin" />
                ) : (
                  <Mic className="w-7 h-7" />
                )}
              </Button>
              {(isListening || isSpeaking) && (
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={handleStop}
                  className="h-12 w-12 rounded-full"
                  data-testid="chat-stop"
                >
                  <Square className="w-4 h-4 fill-current" />
                </Button>
              )}
            </>
          )}
          {isListening && (
            <span className="absolute left-1/2 -top-2 -translate-x-1/2 flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
