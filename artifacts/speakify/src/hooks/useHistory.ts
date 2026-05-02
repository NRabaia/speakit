import { useState, useEffect, useCallback } from "react";

export interface HistoryItem {
  id: string;
  text: string;
  timestamp: number;
}

const STORAGE_KEY = "speakify-history";
const MAX_ITEMS = 20;

function readFromStorage(): HistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HistoryItem =>
        item &&
        typeof item.id === "string" &&
        typeof item.text === "string" &&
        typeof item.timestamp === "number",
    );
  } catch {
    return [];
  }
}

function writeToStorage(items: HistoryItem[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Quota exceeded or storage unavailable — fail silently rather than
    // breaking the speech flow.
  }
}

export function useHistory() {
  const [history, setHistory] = useState<HistoryItem[]>([]);

  useEffect(() => {
    setHistory(readFromStorage());
  }, []);

  const addToHistory = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    setHistory((prev) => {
      // Deduplicate: if the same text already exists, drop it so the new
      // entry takes its place at the top with a fresh timestamp.
      const withoutDup = prev.filter((item) => item.text !== trimmed);
      const next: HistoryItem[] = [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
          text: trimmed,
          timestamp: Date.now(),
        },
        ...withoutDup,
      ].slice(0, MAX_ITEMS);
      writeToStorage(next);
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    writeToStorage([]);
    setHistory([]);
  }, []);

  const removeItem = useCallback((id: string) => {
    setHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeToStorage(next);
      return next;
    });
  }, []);

  return { history, addToHistory, clearHistory, removeItem };
}
