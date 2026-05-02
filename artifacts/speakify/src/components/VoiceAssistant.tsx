import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Bot, Loader2, Send, Sparkles, User } from "lucide-react";

interface Props {
  onSpeak: (text: string) => void;
}

interface Message {
  role: "user" | "assistant";
  content: string;
}

const API_BASE = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/");
const CHAT_ENDPOINT = `${API_BASE}/openai/chat`;
const STATUS_ENDPOINT = `${API_BASE}/openai/status`;

export function VoiceAssistant({ onSpeak }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(STATUS_ENDPOINT)
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d: { enabled?: boolean }) => {
        if (!cancelled) setEnabled(!!d.enabled);
      })
      .catch(() => {
        if (!cancelled) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const send = useCallback(
    async (raw?: string) => {
      const userText = (raw ?? input).trim();
      if (!userText || busy) return;
      setError(null);
      setInput("");
      const next: Message[] = [...messages, { role: "user", content: userText }];
      setMessages(next);
      setBusy(true);
      try {
        const res = await fetch(CHAT_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Speakit-Client": "1",
          },
          body: JSON.stringify({ messages: next }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Request failed (${res.status})`);
        }
        const reply = (data.reply || "").trim();
        if (!reply) throw new Error("Empty reply from assistant");
        setMessages((prev) => [...prev, { role: "assistant", content: reply }]);
        onSpeak(reply);
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({
            top: scrollRef.current.scrollHeight,
            behavior: "smooth",
          });
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Chat failed");
      } finally {
        setBusy(false);
      }
    },
    [busy, input, messages, onSpeak],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  if (enabled === null) return null;
  if (enabled === false) return null;

  return (
    <div
      className="bg-card border rounded-3xl p-6 shadow-sm space-y-4"
      data-testid="voice-assistant"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-primary" />
          </span>
          <div>
            <h3 className="font-semibold text-sm">Voice Assistant</h3>
            <p className="text-xs text-muted-foreground">
              Type or dictate, replies are spoken aloud
            </p>
          </div>
        </div>
        {messages.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
            className="text-xs rounded-full h-8"
            data-testid="assistant-clear"
          >
            Clear chat
          </Button>
        )}
      </div>

      {messages.length > 0 && (
        <div
          ref={scrollRef}
          className="max-h-72 overflow-y-auto space-y-3 pr-1"
          data-testid="assistant-messages"
        >
          {messages.map((m, i) => (
            <div
              key={i}
              className={`flex gap-2 text-sm ${
                m.role === "user" ? "justify-end" : "justify-start"
              }`}
              data-testid={`assistant-msg-${m.role}`}
            >
              {m.role === "assistant" && (
                <Bot className="w-4 h-4 mt-1 text-primary shrink-0" />
              )}
              <div
                className={`px-3 py-2 rounded-2xl max-w-[80%] whitespace-pre-wrap ${
                  m.role === "user"
                    ? "bg-primary text-primary-foreground rounded-br-sm"
                    : "bg-muted rounded-bl-sm"
                }`}
              >
                {m.content}
              </div>
              {m.role === "user" && (
                <User className="w-4 h-4 mt-1 text-muted-foreground shrink-0" />
              )}
            </div>
          ))}
          {busy && (
            <div className="flex gap-2 text-sm justify-start text-muted-foreground">
              <Bot className="w-4 h-4 mt-1 text-primary shrink-0" />
              <div className="px-3 py-2 rounded-2xl bg-muted">
                <Loader2 className="w-4 h-4 animate-spin" />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask anything…"
          disabled={busy}
          className="rounded-xl h-10"
          data-testid="assistant-input"
        />
        <Button
          onClick={() => void send()}
          disabled={busy || !input.trim()}
          className="rounded-xl gap-2"
          data-testid="assistant-send"
        >
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-4 h-4" />
          )}
          Send
        </Button>
      </div>

      {error && (
        <p
          className="text-xs text-destructive font-mono"
          data-testid="assistant-error"
        >
          {error}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground/70">
        Replies powered by OpenAI via Replit AI Integrations · billed to your Replit credits
      </p>
    </div>
  );
}
