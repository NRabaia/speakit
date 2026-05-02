import { useEffect, useMemo, useRef } from "react";

interface Props {
  text: string;
  currentCharIndex: number;
  isPaused?: boolean;
}

function findWordRange(text: string, charIndex: number): [number, number] | null {
  if (charIndex < 0 || charIndex >= text.length) return null;
  if (/\s/.test(text[charIndex])) return null;
  let start = charIndex;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = charIndex;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return [start, end];
}

export function ReadingHighlighter({ text, currentCharIndex, isPaused }: Props) {
  const markRef = useRef<HTMLSpanElement | null>(null);

  const range = useMemo(() => findWordRange(text, currentCharIndex), [text, currentCharIndex]);

  useEffect(() => {
    if (markRef.current) {
      markRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [range?.[0]]);

  if (!text) return null;

  if (!range) {
    return (
      <div
        className="max-h-48 overflow-y-auto rounded-2xl border bg-muted/30 p-4 text-base leading-relaxed font-serif text-muted-foreground whitespace-pre-wrap"
        data-testid="reading-highlighter"
      >
        {text}
      </div>
    );
  }

  const [start, end] = range;
  const before = text.slice(0, start);
  const word = text.slice(start, end);
  const after = text.slice(end);

  return (
    <div
      className="max-h-48 overflow-y-auto rounded-2xl border bg-muted/30 p-4 text-base leading-relaxed font-serif whitespace-pre-wrap"
      data-testid="reading-highlighter"
    >
      <span className="text-muted-foreground">{before}</span>
      <span
        ref={markRef}
        className={`inline-block px-1 -mx-1 rounded ${
          isPaused
            ? "bg-muted-foreground/20 text-foreground"
            : "bg-primary/20 text-foreground font-semibold"
        } transition-colors`}
        data-testid="reading-highlighter-current-word"
      >
        {word}
      </span>
      <span className="text-muted-foreground">{after}</span>
    </div>
  );
}
