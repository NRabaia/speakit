import { useState, useEffect, useRef, useCallback } from "react";
import { useSpeech } from "@/hooks/useSpeech";
import { useRecognition } from "@/hooks/useRecognition";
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
} from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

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

export default function Home() {
  const {
    text, setText, isPlaying, isPaused,
    voices, selectedVoice, setVoice,
    rate, setRate, pitch, setPitch,
    speak, pause, resume, stop, isSupported,
  } = useSpeech();

  const { theme, setTheme } = useTheme();
  const [origin, setOrigin] = useState("");

  // --- STT state ---
  const confirmedTextRef = useRef(text);
  const [interimText, setInterimText] = useState("");

  // Integration features
  const [autoCopy, setAutoCopy] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookStatus, setWebhookStatus] = useState<"idle" | "sending" | "ok" | "err">("idle");
  const [transcriptCopied, setTranscriptCopied] = useState(false);

  // Read URL params on mount
  useEffect(() => {
    setOrigin(window.location.origin);
    const params = new URLSearchParams(window.location.search);
    const webhookParam = params.get("webhook");
    if (webhookParam) setWebhookUrl(decodeURIComponent(webhookParam));
  }, []);

  // Keep confirmedTextRef in sync with manual edits
  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      confirmedTextRef.current = e.target.value;
      setText(e.target.value);
      setInterimText("");
    },
    [setText],
  );

  // Called on every finalized STT chunk
  const handleFinalTranscript = useCallback(
    (chunk: string) => {
      // Auto-copy: copy the entire accumulated text
      if (autoCopy) {
        const full = confirmedTextRef.current;
        navigator.clipboard.writeText(full).catch(() => {});
      }

      // Webhook: POST { text, chunk, timestamp } to configured URL
      if (webhookUrl.trim()) {
        setWebhookStatus("sending");
        fetch(webhookUrl.trim(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: confirmedTextRef.current,
            chunk,
            timestamp: new Date().toISOString(),
          }),
        })
          .then(() => {
            setWebhookStatus("ok");
            setTimeout(() => setWebhookStatus("idle"), 2000);
          })
          .catch(() => {
            setWebhookStatus("err");
            setTimeout(() => setWebhookStatus("idle"), 3000);
          });
      }
    },
    [autoCopy, webhookUrl],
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

  const { status: recStatus, toggle: toggleMic, start: startMic } = useRecognition({
    onTranscript: handleTranscript,
    onFinalTranscript: handleFinalTranscript,
  });

  const isListening = recStatus === "listening";
  const micUnsupported = recStatus === "unsupported";

  // ?autorecord=true — start mic on load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("autorecord") === "true" && recStatus === "idle") {
      setTimeout(() => startMic(), 300);
    }
  }, []);

  const handleCopyTranscript = () => {
    navigator.clipboard.writeText(text);
    setTranscriptCopied(true);
    setTimeout(() => setTranscriptCopied(false), 1800);
  };

  const handleCopyTtsLink = () => {
    const url = new URL(window.location.origin);
    if (text) {
      url.searchParams.set("text", text);
      url.searchParams.set("autoplay", "true");
    }
    navigator.clipboard.writeText(url.toString());
  };

  const sttShareUrl = `${origin}/?autorecord=true${webhookUrl ? `&webhook=${encodeURIComponent(webhookUrl)}` : ""}`;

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
      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-8 pb-24">

        {/* Header */}
        <header className="flex items-center justify-between pt-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-primary">SpeakIt</h1>
            <p className="text-muted-foreground mt-1 font-mono text-sm tracking-wide">
              Free browser text-to-speech &amp; speech-to-text
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="rounded-full"
            data-testid="button-theme-toggle"
          >
            {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </Button>
        </header>

        {/* Text Area */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Text</span>
            <div className="flex items-center gap-2">
              {/* Auto-copy toggle */}
              {!micUnsupported && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground mr-2" title="Automatically copy each recognized sentence to clipboard">
                  <span>Auto-copy</span>
                  <Switch
                    checked={autoCopy}
                    onCheckedChange={setAutoCopy}
                    data-testid="switch-auto-copy"
                  />
                </div>
              )}
              {/* Copy transcript button */}
              {text && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCopyTranscript}
                  className="gap-1.5 rounded-full text-xs"
                  data-testid="button-copy-transcript"
                >
                  {transcriptCopied ? <Check className="w-3.5 h-3.5 text-primary" /> : <Copy className="w-3.5 h-3.5" />}
                  {transcriptCopied ? "Copied" : "Copy"}
                </Button>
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
                  {isListening ? (
                    <><MicOff className="w-4 h-4" /> Stop</>
                  ) : (
                    <><Mic className="w-4 h-4" /> Dictate</>
                  )}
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
            {webhookStatus === "err" && "Webhook failed — check URL"}
          </div>
        )}

        {/* TTS Controls */}
        <div className="bg-card border rounded-3xl p-6 shadow-sm space-y-8">
          <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Text to Speech
          </span>

          <div className="flex items-center justify-center gap-4">
            {isPlaying ? (
              <Button size="lg" onClick={pause}
                className="h-16 w-16 rounded-full shadow-lg shadow-primary/20 hover:scale-105 transition-transform"
                data-testid="button-pause">
                <Pause className="w-8 h-8 fill-current" />
              </Button>
            ) : (
              <Button size="lg" onClick={isPaused ? resume : speak}
                disabled={!text.trim()}
                className={`h-16 w-16 rounded-full shadow-lg transition-all ${
                  text.trim() ? "shadow-primary/20 hover:scale-105" : "opacity-50"
                }`}
                data-testid="button-play">
                <Play className="w-8 h-8 fill-current ml-1" />
              </Button>
            )}
            <Button variant="secondary" size="lg" onClick={stop}
              disabled={!isPlaying && !isPaused}
              className="h-14 w-14 rounded-full"
              data-testid="button-stop">
              <Square className="w-5 h-5 fill-current" />
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4 border-t">
            <div className="space-y-3">
              <label className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">Voice</label>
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

        {/* Webhook config card */}
        {!micUnsupported && (
          <div className="bg-card border rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="h-8 w-8 rounded-xl bg-primary/10 flex items-center justify-center">
                <Zap className="w-4 h-4 text-primary" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Webhook — send transcripts anywhere</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Every recognized sentence is POSTed as JSON to this URL — works with Zapier, Make, n8n, AI APIs, or your own server.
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
              {webhookUrl && (
                <Button variant="outline" size="sm" className="shrink-0 rounded-xl"
                  onClick={() => {
                    navigator.clipboard.writeText(JSON.stringify({ text: "hello world", chunk: "hello world", timestamp: new Date().toISOString() }, null, 2));
                  }}
                  title="Copy sample payload"
                >
                  <Copy className="w-4 h-4" />
                </Button>
              )}
            </div>
            {webhookUrl && (
              <p className="text-xs text-muted-foreground font-mono bg-muted rounded-lg px-3 py-2">
                POST {`{ "text": "...", "chunk": "...", "timestamp": "..." }`}
              </p>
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
                <TabsTrigger value="stt" className="flex-1">Speech to Text</TabsTrigger>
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

              {/* STT tab */}
              <TabsContent value="stt" className="space-y-4 mt-4">
                <p className="text-sm text-muted-foreground">
                  Start the microphone automatically and stream transcripts to any tool via webhook — works with Zapier, Make, n8n, or direct AI API calls.
                </p>
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-start mic</div>
                  <CodeBlock>{`${origin}/?autorecord=true`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Auto-start + send to webhook</div>
                  <CodeBlock>{sttShareUrl}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Webhook payload (JSON POST)</div>
                  <CodeBlock>{`{\n  "text": "full transcript so far",\n  "chunk": "last recognized sentence",\n  "timestamp": "2024-01-01T12:00:00.000Z"\n}`}</CodeBlock>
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
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open as popup &amp; receive transcript</div>
                  <CodeBlock>{`const win = window.open('${origin}/?autorecord=true');\n\n// Receive transcript via postMessage\nwindow.addEventListener('message', (e) => {\n  if (e.origin !== '${origin}') return;\n  if (e.data?.type === 'speakit:transcript') {\n    console.log('Transcript:', e.data.text);\n  }\n});`}</CodeBlock>
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Send text to speak (TTS via iframe)</div>
                  <CodeBlock>{`const frame = document.querySelector('iframe');\nframe.contentWindow.postMessage(\n  { type: 'speakit:speak', text: 'Hello from my app!' },\n  '${origin}'\n);`}</CodeBlock>
                </div>
              </TabsContent>
            </Tabs>
          </CollapsibleContent>
        </Collapsible>

      </div>
    </div>
  );
}
