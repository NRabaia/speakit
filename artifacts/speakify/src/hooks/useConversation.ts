import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type ChatRole = "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  // OpenAI-compatible JSON-stringified arguments. Some models also send
  // pre-parsed objects; we always normalize to a string when storing.
  arguments: string;
  // User-supplied result, set once the user submits a value back to the
  // assistant. Once set, the corresponding tool-role message is appended
  // to the thread and the request loop continues.
  result?: string;
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: number;
  // Assistant-only: any function/tool calls the model wants the page to run.
  toolCalls?: ToolCall[];
  // Tool-role only: id of the assistant tool call this result satisfies,
  // and the function name (mirrored for convenience / display).
  toolCallId?: string;
  toolName?: string;
}

export interface ChatThread {
  id: string;
  title: string;
  webhookUrl?: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

interface ThreadStore {
  version: 2;
  activeId: string | null;
  threads: ChatThread[];
}

const STORAGE_KEY = "speakit:chat:threads:v2";
const LEGACY_KEY = "speakit:chat:v1";
const MAX_MESSAGES = 200;
const MAX_THREADS = 50;

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isMessage(m: unknown): m is ChatMessage {
  if (!m || typeof m !== "object") return false;
  const o = m as ChatMessage;
  if (typeof o.id !== "string") return false;
  if (o.role !== "user" && o.role !== "assistant" && o.role !== "tool") {
    return false;
  }
  if (typeof o.content !== "string") return false;
  if (typeof o.timestamp !== "number") return false;
  if (o.toolCalls !== undefined && !Array.isArray(o.toolCalls)) return false;
  return true;
}

function isThread(t: unknown): t is ChatThread {
  if (!t || typeof t !== "object") return false;
  const o = t as ChatThread;
  return (
    typeof o.id === "string" &&
    typeof o.title === "string" &&
    Array.isArray(o.messages) &&
    o.messages.every(isMessage) &&
    typeof o.createdAt === "number" &&
    typeof o.updatedAt === "number"
  );
}

function readLegacyMessages(): ChatMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LEGACY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isMessage);
  } catch {
    return [];
  }
}

function makeThread(title: string, messages: ChatMessage[] = []): ChatThread {
  const now = Date.now();
  return {
    id: newId(),
    title,
    messages,
    createdAt: now,
    updatedAt: now,
  };
}

function readStore(): ThreadStore {
  if (typeof window === "undefined") {
    return { version: 2, activeId: null, threads: [] };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as ThreadStore).threads)
      ) {
        const threads = (parsed as ThreadStore).threads.filter(isThread);
        const activeId = (parsed as ThreadStore).activeId;
        const validActive =
          typeof activeId === "string" && threads.some((t) => t.id === activeId)
            ? activeId
            : threads[0]?.id ?? null;
        return { version: 2, activeId: validActive, threads };
      }
    }
  } catch {
    // fall through to migration / fresh
  }
  // Migrate legacy single-thread storage if present.
  const legacy = readLegacyMessages();
  if (legacy.length > 0) {
    const t = makeThread("Conversation 1", legacy);
    return { version: 2, activeId: t.id, threads: [t] };
  }
  return { version: 2, activeId: null, threads: [] };
}

function writeStore(store: ThreadStore) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // quota — ignore
  }
}

// Suggest a thread title from the first user message.
function suggestTitle(messages: ChatMessage[]): string | null {
  const first = messages.find((m) => m.role === "user");
  if (!first) return null;
  const t = first.content.trim().replace(/\s+/g, " ");
  if (!t) return null;
  return t.length > 40 ? t.slice(0, 40).trimEnd() + "…" : t;
}

export function useConversation() {
  const [store, setStore] = useState<ThreadStore>({
    version: 2,
    activeId: null,
    threads: [],
  });
  const [hydrated, setHydrated] = useState(false);
  // Mirror of the latest store so synchronous helpers (e.g. ensuring an
  // active thread exists before adding a message) can read state without
  // relying on the React commit cycle.
  const storeRef = useRef<ThreadStore>({
    version: 2,
    activeId: null,
    threads: [],
  });

  useEffect(() => {
    const initial = readStore();
    storeRef.current = initial;
    setStore(initial);
    setHydrated(true);
  }, []);

  useEffect(() => {
    storeRef.current = store;
    if (hydrated) writeStore(store);
  }, [store, hydrated]);

  const activeThread = useMemo<ChatThread | null>(
    () => store.threads.find((t) => t.id === store.activeId) ?? null,
    [store],
  );
  const messages = activeThread?.messages ?? [];

  // Mutate a specific thread by id. Used by every message op so the target
  // thread is decided synchronously by the caller, never inside a setState
  // updater (which can lag behind under React batching).
  const patchThread = useCallback(
    (threadId: string, mut: (t: ChatThread) => ChatThread) => {
      const now = Date.now();
      const cur = storeRef.current;
      storeRef.current = {
        ...cur,
        threads: cur.threads.map((t) =>
          t.id === threadId ? { ...mut(t), updatedAt: now } : t,
        ),
      };
      setStore((prev) => ({
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === threadId ? { ...mut(t), updatedAt: now } : t,
        ),
      }));
    },
    [],
  );

  // Synchronously ensure an active thread exists and return its id. Auto-
  // creates "Conversation 1" on first use so message ops never have to
  // wait for a React commit before knowing where to write.
  const ensureActiveThread = useCallback((): string => {
    const cur = storeRef.current;
    if (cur.activeId && cur.threads.some((t) => t.id === cur.activeId)) {
      return cur.activeId;
    }
    const t = makeThread("Conversation 1");
    storeRef.current = {
      ...cur,
      threads: [...cur.threads, t],
      activeId: t.id,
    };
    setStore((prev) => {
      if (prev.activeId && prev.threads.some((x) => x.id === prev.activeId)) {
        return prev;
      }
      return { ...prev, threads: [...prev.threads, t], activeId: t.id };
    });
    return t.id;
  }, []);

  const addUser = useCallback(
    (content: string): { msg: ChatMessage; threadId: string } | null => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const threadId = ensureActiveThread();
      const msg: ChatMessage = {
        id: newId(),
        role: "user",
        content: trimmed,
        timestamp: Date.now(),
      };
      patchThread(threadId, (t) => {
        const nextMessages = [...t.messages, msg].slice(-MAX_MESSAGES);
        const title =
          t.title === "New conversation" || t.title.startsWith("Conversation ")
            ? suggestTitle(nextMessages) ?? t.title
            : t.title;
        return { ...t, messages: nextMessages, title };
      });
      return { msg, threadId };
    },
    [ensureActiveThread, patchThread],
  );

  const addAssistant = useCallback(
    (content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const threadId = ensureActiveThread();
      const msg: ChatMessage = {
        id: newId(),
        role: "assistant",
        content: trimmed,
        timestamp: Date.now(),
      };
      patchThread(threadId, (t) => ({
        ...t,
        messages: [...t.messages, msg].slice(-MAX_MESSAGES),
      }));
      return msg;
    },
    [ensureActiveThread, patchThread],
  );

  const addAssistantTo = useCallback(
    (threadId: string, content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const msg: ChatMessage = {
        id: newId(),
        role: "assistant",
        content: trimmed,
        timestamp: Date.now(),
      };
      patchThread(threadId, (t) => ({
        ...t,
        messages: [...t.messages, msg].slice(-MAX_MESSAGES),
      }));
      return msg;
    },
    [patchThread],
  );

  // Append an assistant message that includes one or more pending tool
  // calls. The page renders these as collapsible cards; once the user
  // submits a result, setToolResultIn updates the corresponding entry
  // and the request loop sends a follow-up turn.
  const addAssistantWithToolsTo = useCallback(
    (
      threadId: string,
      content: string,
      toolCalls: ToolCall[],
    ): string => {
      const id = newId();
      const msg: ChatMessage = {
        id,
        role: "assistant",
        content,
        timestamp: Date.now(),
        toolCalls: toolCalls.map((c) => ({ ...c })),
      };
      patchThread(threadId, (t) => ({
        ...t,
        messages: [...t.messages, msg].slice(-MAX_MESSAGES),
      }));
      return id;
    },
    [patchThread],
  );

  // Append a tool-role message that satisfies a previous assistant tool
  // call. These get serialized into the OpenAI-style messages array on
  // the next webhook turn.
  const addToolResultTo = useCallback(
    (
      threadId: string,
      toolCallId: string,
      toolName: string,
      result: string,
    ): ChatMessage => {
      const msg: ChatMessage = {
        id: newId(),
        role: "tool",
        content: result,
        timestamp: Date.now(),
        toolCallId,
        toolName,
      };
      patchThread(threadId, (t) => ({
        ...t,
        messages: [...t.messages, msg].slice(-MAX_MESSAGES),
      }));
      return msg;
    },
    [patchThread],
  );

  // Mark a specific tool call inside an assistant message as completed.
  // Used to stash the user-supplied result on the bubble itself so the
  // card can swap from input mode to a read-only "Result sent" state.
  const setToolResultIn = useCallback(
    (
      threadId: string,
      messageId: string,
      toolCallId: string,
      result: string,
    ) => {
      patchThread(threadId, (t) => ({
        ...t,
        messages: t.messages.map((m) => {
          if (m.id !== messageId || !m.toolCalls) return m;
          return {
            ...m,
            toolCalls: m.toolCalls.map((c) =>
              c.id === toolCallId ? { ...c, result } : c,
            ),
          };
        }),
      }));
    },
    [patchThread],
  );

  const addAssistantPending = useCallback((): {
    id: string;
    threadId: string;
  } => {
    const threadId = ensureActiveThread();
    const id = newId();
    const msg: ChatMessage = {
      id,
      role: "assistant",
      content: "",
      timestamp: Date.now(),
    };
    patchThread(threadId, (t) => ({
      ...t,
      messages: [...t.messages, msg].slice(-MAX_MESSAGES),
    }));
    return { id, threadId };
  }, [ensureActiveThread, patchThread]);

  // Thread-scoped pending message: anchors a streaming reply to a specific
  // thread regardless of which thread the user has selected by the time the
  // first chunk arrives.
  const addAssistantPendingTo = useCallback(
    (threadId: string): string => {
      const id = newId();
      const msg: ChatMessage = {
        id,
        role: "assistant",
        content: "",
        timestamp: Date.now(),
      };
      patchThread(threadId, (t) => ({
        ...t,
        messages: [...t.messages, msg].slice(-MAX_MESSAGES),
      }));
      return id;
    },
    [patchThread],
  );

  const updateAssistant = useCallback(
    (id: string, content: string) => {
      const threadId = storeRef.current.activeId;
      if (!threadId) return;
      patchThread(threadId, (t) => ({
        ...t,
        messages: t.messages.map((m) => (m.id === id ? { ...m, content } : m)),
      }));
    },
    [patchThread],
  );

  // Thread-scoped variant: write to a specific thread regardless of the
  // currently active one.
  const updateAssistantIn = useCallback(
    (threadId: string, id: string, content: string) => {
      patchThread(threadId, (t) => ({
        ...t,
        messages: t.messages.map((m) => (m.id === id ? { ...m, content } : m)),
      }));
    },
    [patchThread],
  );

  const removeMessage = useCallback(
    (id: string) => {
      const threadId = storeRef.current.activeId;
      if (!threadId) return;
      patchThread(threadId, (t) => ({
        ...t,
        messages: t.messages.filter((m) => m.id !== id),
      }));
    },
    [patchThread],
  );

  const removeMessageIn = useCallback(
    (threadId: string, id: string) => {
      patchThread(threadId, (t) => ({
        ...t,
        messages: t.messages.filter((m) => m.id !== id),
      }));
    },
    [patchThread],
  );

  // Clear the messages of the active thread without deleting the thread.
  const clear = useCallback(() => {
    const threadId = storeRef.current.activeId;
    if (!threadId) return;
    patchThread(threadId, (t) => ({ ...t, messages: [] }));
  }, [patchThread]);

  // Thread CRUD ------------------------------------------------------------

  const newThread = useCallback((title?: string, webhookUrl?: string) => {
    const t = makeThread(title?.trim() || "New conversation");
    if (webhookUrl) t.webhookUrl = webhookUrl;
    setStore((prev) => {
      const threads = [...prev.threads, t].slice(-MAX_THREADS);
      return { ...prev, threads, activeId: t.id };
    });
    return t.id;
  }, []);

  const selectThread = useCallback((id: string) => {
    setStore((prev) =>
      prev.threads.some((t) => t.id === id) ? { ...prev, activeId: id } : prev,
    );
  }, []);

  const renameThread = useCallback((id: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setStore((prev) => ({
      ...prev,
      threads: prev.threads.map((t) =>
        t.id === id ? { ...t, title: trimmed, updatedAt: Date.now() } : t,
      ),
    }));
  }, []);

  const deleteThread = useCallback((id: string) => {
    setStore((prev) => {
      const threads = prev.threads.filter((t) => t.id !== id);
      const activeId =
        prev.activeId === id ? threads[0]?.id ?? null : prev.activeId;
      return { ...prev, threads, activeId };
    });
  }, []);

  const setThreadWebhook = useCallback((id: string, url: string | null) => {
    setStore((prev) => ({
      ...prev,
      threads: prev.threads.map((t) =>
        t.id === id
          ? {
              ...t,
              webhookUrl: url?.trim() ? url.trim() : undefined,
              updatedAt: Date.now(),
            }
          : t,
      ),
    }));
  }, []);

  // Exports operate on the active thread.
  const exportJson = useCallback(
    () => JSON.stringify(messages, null, 2),
    [messages],
  );
  const exportMarkdown = useCallback(() => {
    return messages
      .map((m) => {
        const who =
          m.role === "user"
            ? "**You**"
            : m.role === "tool"
            ? `**Tool result (${m.toolName ?? "unnamed"})**`
            : "**Assistant**";
        const tools = m.toolCalls?.length
          ? "\n\n" +
            m.toolCalls
              .map(
                (c) =>
                  `_Tool call: \`${c.name}(${c.arguments})\`${
                    c.result ? ` → ${c.result}` : " — pending"
                  }_`,
              )
              .join("\n")
          : "";
        return `${who}:\n\n${m.content}${tools}`;
      })
      .join("\n\n---\n\n");
  }, [messages]);
  const exportPlain = useCallback(
    () =>
      messages
        .map((m) => {
          const who =
            m.role === "user"
              ? "You"
              : m.role === "tool"
              ? `Tool result (${m.toolName ?? "unnamed"})`
              : "Assistant";
          const tools = m.toolCalls?.length
            ? " " +
              m.toolCalls
                .map(
                  (c) =>
                    `[tool: ${c.name}(${c.arguments})${
                      c.result ? ` → ${c.result}` : " (pending)"
                    }]`,
                )
                .join(" ")
            : "";
          return `${who}: ${m.content}${tools}`;
        })
        .join("\n\n"),
    [messages],
  );

  return {
    // Active-thread state
    messages,
    hydrated,
    activeThread,
    activeThreadId: store.activeId,
    threads: store.threads,
    // Message ops (active thread)
    addUser,
    addAssistant,
    addAssistantPending,
    updateAssistant,
    removeMessage,
    clear,
    // Thread-scoped variants for in-flight requests
    addAssistantTo,
    addAssistantWithToolsTo,
    addAssistantPendingTo,
    addToolResultTo,
    setToolResultIn,
    updateAssistantIn,
    removeMessageIn,
    // Thread ops
    newThread,
    selectThread,
    renameThread,
    deleteThread,
    setThreadWebhook,
    // Exports
    exportJson,
    exportMarkdown,
    exportPlain,
  };
}
