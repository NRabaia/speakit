import { useState, useEffect, useRef, useCallback } from "react";
import { useSpeech } from "@/hooks/useSpeech";
import { useRecognition } from "@/hooks/useRecognition";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useTheme } from "@/components/ThemeProvider";
import { Play, Pause, Square, Moon, Sun, Link as LinkIcon, AlertCircle, Mic, MicOff } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

export default function Home() {
  const {
    text,
    setText,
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
  } = useSpeech();

  const { theme, setTheme } = useTheme();
  const [isCopied, setIsCopied] = useState(false);
  const [origin, setOrigin] = useState("");

  // Speech-to-text: keep a stable base text and overlay interim results
  const confirmedTextRef = useRef(text);
  const [interimText, setInterimText] = useState("");

  // Keep confirmedTextRef in sync when user edits the textarea manually
  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      confirmedTextRef.current = e.target.value;
      setText(e.target.value);
      setInterimText("");
    },
    [setText],
  );

  const handleTranscript = useCallback(
    (transcript: string, isFinal: boolean) => {
      if (isFinal) {
        const separator =
          confirmedTextRef.current && !confirmedTextRef.current.endsWith(" ")
            ? " "
            : "";
        const next = confirmedTextRef.current + separator + transcript;
        confirmedTextRef.current = next;
        setText(next);
        setInterimText("");
      } else {
        setInterimText(transcript);
      }
    },
    [setText],
  );

  const { status: recStatus, toggle: toggleMic } = useRecognition({
    onTranscript: handleTranscript,
  });

  const isListening = recStatus === "listening";
  const micUnsupported = recStatus === "unsupported";

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const handleCopyLink = () => {
    const url = new URL(window.location.origin);
    if (text) {
      url.searchParams.set("text", text);
      url.searchParams.set("autoplay", "true");
    }
    navigator.clipboard.writeText(url.toString());
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  if (!isSupported) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <div className="max-w-md text-center space-y-4">
          <AlertCircle className="w-12 h-12 text-destructive mx-auto" />
          <h1 className="text-2xl font-semibold">Browser Not Supported</h1>
          <p className="text-muted-foreground">
            Sorry, your browser does not support the Web Speech API. Please try
            a modern browser like Chrome, Firefox, or Edge.
          </p>
        </div>
      </div>
    );
  }

  const displayText = isListening && interimText ? text + (text && !text.endsWith(" ") ? " " : "") + interimText : text;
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

        {/* Text Input Section */}
        <div className="space-y-3">
          {/* Section label row */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Text
            </span>
            {/* Mic toggle button */}
            {!micUnsupported && (
              <Button
                variant={isListening ? "default" : "outline"}
                size="sm"
                onClick={toggleMic}
                className={`gap-2 rounded-full transition-all ${
                  isListening
                    ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground shadow-lg shadow-destructive/20 animate-pulse"
                    : ""
                }`}
                data-testid="button-mic-toggle"
              >
                {isListening ? (
                  <>
                    <MicOff className="w-4 h-4" />
                    Stop recording
                  </>
                ) : (
                  <>
                    <Mic className="w-4 h-4" />
                    Dictate
                  </>
                )}
              </Button>
            )}
          </div>

          {/* Textarea */}
          <div className="relative group">
            <Textarea
              placeholder={
                isListening
                  ? "Listening... speak now"
                  : "Paste or type your text here, or click Dictate to speak..."
              }
              value={displayText}
              onChange={handleTextChange}
              className={`min-h-[240px] resize-y text-lg leading-relaxed p-6 rounded-2xl bg-card shadow-sm focus-visible:ring-primary/20 font-serif transition-all ${
                isListening
                  ? "border-destructive ring-2 ring-destructive/20"
                  : "border-card-border"
              }`}
              data-testid="input-text"
            />
            {/* Listening pulse indicator */}
            {isListening && (
              <div className="absolute top-4 left-5 flex items-center gap-2 pointer-events-none">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive" />
                </span>
                <span className="text-xs font-mono text-destructive font-semibold tracking-wide">
                  REC
                </span>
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

          {/* Interim transcript hint */}
          {isListening && interimText && (
            <p className="text-xs text-muted-foreground italic px-1">
              Recognizing: &ldquo;{interimText}&rdquo;
            </p>
          )}
        </div>

        {/* TTS Controls Panel */}
        <div className="bg-card border rounded-3xl p-6 shadow-sm space-y-8">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Text to Speech
            </span>
          </div>

          {/* Play controls */}
          <div className="flex items-center justify-center gap-4">
            {isPlaying ? (
              <Button
                size="lg"
                onClick={pause}
                className="h-16 w-16 rounded-full shadow-lg shadow-primary/20 hover:scale-105 transition-transform"
                data-testid="button-pause"
              >
                <Pause className="w-8 h-8 fill-current" />
              </Button>
            ) : (
              <Button
                size="lg"
                onClick={isPaused ? resume : speak}
                disabled={!text.trim()}
                className={`h-16 w-16 rounded-full shadow-lg transition-all ${
                  text.trim() ? "shadow-primary/20 hover:scale-105" : "opacity-50"
                }`}
                data-testid="button-play"
              >
                <Play className="w-8 h-8 fill-current ml-1" />
              </Button>
            )}

            <Button
              variant="secondary"
              size="lg"
              onClick={stop}
              disabled={!isPlaying && !isPaused}
              className="h-14 w-14 rounded-full"
              data-testid="button-stop"
            >
              <Square className="w-5 h-5 fill-current" />
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4 border-t">
            {/* Voice Selection */}
            <div className="space-y-3">
              <label className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                Voice
              </label>
              <Select
                value={selectedVoice?.name}
                onValueChange={(val) => {
                  const voice = voices.find(v => v.name === val);
                  if (voice) setVoice(voice);
                }}
              >
                <SelectTrigger className="h-12 rounded-xl bg-background" data-testid="select-voice">
                  <SelectValue placeholder="Select a voice" />
                </SelectTrigger>
                <SelectContent>
                  {voices.map((voice) => (
                    <SelectItem key={voice.name} value={voice.name}>
                      <span className="flex items-center justify-between w-full pr-4">
                        <span>{voice.name}</span>
                        <span className="text-xs text-muted-foreground ml-2">{voice.lang}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Sliders */}
            <div className="space-y-6">
              <div className="space-y-4">
                <div className="flex justify-between items-center text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                  <label>Speed</label>
                  <span className="text-foreground font-mono">{rate.toFixed(1)}x</span>
                </div>
                <Slider
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={[rate]}
                  onValueChange={([val]) => setRate(val)}
                  className="py-1"
                  data-testid="slider-rate"
                />
              </div>

              <div className="space-y-4">
                <div className="flex justify-between items-center text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                  <label>Pitch</label>
                  <span className="text-foreground font-mono">{pitch.toFixed(1)}</span>
                </div>
                <Slider
                  min={0}
                  max={2}
                  step={0.1}
                  value={[pitch]}
                  onValueChange={([val]) => setPitch(val)}
                  className="py-1"
                  data-testid="slider-pitch"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Integration Section */}
        <Collapsible className="border rounded-2xl bg-card overflow-hidden">
          <CollapsibleTrigger
            className="w-full flex items-center justify-between p-6 hover:bg-muted/50 transition-colors"
            data-testid="button-integration-toggle"
          >
            <div>
              <h3 className="font-semibold text-left">Integrate with other tools</h3>
              <p className="text-sm text-muted-foreground text-left mt-1">
                Send any text to SpeakIt by adding it to the URL — no sign-up, no API key, completely free
              </p>
            </div>
            <LinkIcon className="w-5 h-5 text-muted-foreground" />
          </CollapsibleTrigger>
          <CollapsibleContent className="p-6 pt-0 border-t space-y-6">
            <div className="space-y-4 mt-6">
              <div className="space-y-2">
                <div className="text-sm font-medium">Basic Text</div>
                <code className="block p-3 rounded-lg bg-muted text-sm break-all font-mono">
                  {origin}/?text=Hello+World
                </code>
              </div>
              <div className="space-y-2">
                <div className="text-sm font-medium">Auto-play</div>
                <code className="block p-3 rounded-lg bg-muted text-sm break-all font-mono">
                  {origin}/?text=Your+text+here&autoplay=true
                </code>
              </div>
              <div className="space-y-2">
                <div className="text-sm font-medium">Encoded text</div>
                <code className="block p-3 rounded-lg bg-muted text-sm break-all font-mono text-muted-foreground">
                  {origin}/?text=encodeURIComponent(text)&autoplay=true
                </code>
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                onClick={handleCopyLink}
                variant="secondary"
                className="gap-2"
                data-testid="button-copy-link"
              >
                <LinkIcon className="w-4 h-4" />
                {isCopied ? "Copied to clipboard!" : "Copy URL for current text"}
              </Button>
            </div>

            <div className="rounded-xl border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted">
                  <tr>
                    <th className="px-4 py-3 text-left font-medium">Parameter</th>
                    <th className="px-4 py-3 text-left font-medium">Type</th>
                    <th className="px-4 py-3 text-left font-medium">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="px-4 py-3 font-mono text-primary">?text</td>
                    <td className="px-4 py-3 font-mono text-muted-foreground">string</td>
                    <td className="px-4 py-3">The text content to be read aloud. Should be URL encoded.</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-mono text-primary">?autoplay</td>
                    <td className="px-4 py-3 font-mono text-muted-foreground">boolean</td>
                    <td className="px-4 py-3">
                      If <code className="bg-muted px-1 rounded">true</code>, instantly starts playing the text upon loading.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CollapsibleContent>
        </Collapsible>

      </div>
    </div>
  );
}
