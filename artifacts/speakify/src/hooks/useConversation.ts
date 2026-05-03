import { useCallback, useEffect, useState } from "react";

export type ChatRole = "user" | "assistant";
export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: number;
}

const STORAGE_KEY = "speakit:chat:v1";
const MAX_MESSAGES = 200;

function readStorage(): ChatMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ChatMessage =>
        m &&
        typeof m.id === "string" &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        typeof m.timestamp === "number",
    );
  } catch {
    return [];
  }
}

function writeStorage(messages: ChatMessage[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
  } catch {
    // quota — ignore
  }
}

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useConversation() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setMessages(readStorage());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) writeStorage(messages);
  }, [messages, hydrated]);

  const addUser = useCallback((content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return null;
    const msg: ChatMessage = {
      id: newId(),
      role: "user",
      content: trimmed,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, msg].slice(-MAX_MESSAGES));
    return msg;
  }, []);

  const addAssistant = useCallback((content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return null;
    const msg: ChatMessage = {
      id: newId(),
      role: "assistant",
      content: trimmed,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, msg].slice(-MAX_MESSAGES));
    return msg;
  }, []);

  // Append an empty assistant message and return its id. Use with
  // updateAssistant to render a streaming reply incrementally.
  const addAssistantPending = useCallback(() => {
    const id = newId();
    const msg: ChatMessage = {
      id,
      role: "assistant",
      content: "",
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, msg].slice(-MAX_MESSAGES));
    return id;
  }, []);

  const updateAssistant = useCallback((id: string, content: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, content } : m)),
    );
  }, []);

  const removeMessage = useCallback((id: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const clear = useCallback(() => {
    setMessages([]);
  }, []);

  const exportJson = useCallback(
    () => JSON.stringify(messages, null, 2),
    [messages],
  );

  const exportMarkdown = useCallback(() => {
    return messages
      .map((m) => {
        const who = m.role === "user" ? "**You**" : "**Assistant**";
        return `${who}:\n\n${m.content}`;
      })
      .join("\n\n---\n\n");
  }, [messages]);

  const exportPlain = useCallback(
    () =>
      messages
        .map(
          (m) => `${m.role === "user" ? "You" : "Assistant"}: ${m.content}`,
        )
        .join("\n\n"),
    [messages],
  );

  return {
    messages,
    hydrated,
    addUser,
    addAssistant,
    addAssistantPending,
    updateAssistant,
    removeMessage,
    clear,
    exportJson,
    exportMarkdown,
    exportPlain,
  };
}
