import { test, expect, type Page } from "@playwright/test";

const SETTINGS_KEY = "speakit:settings:v1";
const CHAT_KEY = "speakit:chat:v1";

async function presetWebhook(page: Page) {
  await page.addInitScript(
    ({ key, value }) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {}
    },
    {
      key: SETTINGS_KEY,
      value: JSON.stringify({
        webhookUrl: "https://example.test/hook",
        language: "en-US",
      }),
    },
  );
}

// Install a fake SpeechRecognition implementation before the page loads.
// Exposes `__speakitMock.emit({ transcript, isFinal })` so tests can drive
// final/interim results through the same code path the real mic would use.
async function installSpeechRecognitionMock(page: Page) {
  await page.addInitScript(() => {
    type Listener = ((ev: unknown) => void) | null;
    class FakeRecognition {
      continuous = false;
      interimResults = false;
      lang = "en-US";
      onstart: Listener = null;
      onresult: Listener = null;
      onerror: Listener = null;
      onend: Listener = null;
      private started = false;
      start() {
        if (this.started) return;
        this.started = true;
        const w = window as unknown as {
          __speakitMock: { instance: FakeRecognition | null };
        };
        w.__speakitMock.instance = this;
        setTimeout(() => this.onstart?.({}), 0);
      }
      stop() {
        if (!this.started) return;
        this.started = false;
        const w = window as unknown as {
          __speakitMock: { instance: FakeRecognition | null };
        };
        if (w.__speakitMock.instance === this) {
          w.__speakitMock.instance = null;
        }
        setTimeout(() => this.onend?.({}), 0);
      }
    }
    const w = window as unknown as {
      SpeechRecognition: typeof FakeRecognition;
      webkitSpeechRecognition: typeof FakeRecognition;
      __speakitMock: {
        instance: FakeRecognition | null;
        emit: (opts: { transcript: string; isFinal: boolean }) => void;
      };
    };
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    w.__speakitMock = {
      instance: null,
      emit: ({ transcript, isFinal }) => {
        const inst = w.__speakitMock.instance;
        if (!inst) throw new Error("No active recognizer");
        inst.onresult?.({
          resultIndex: 0,
          results: [
            Object.assign([{ transcript }], { isFinal }),
          ],
        });
      },
    };
    // Stub speechSynthesis to avoid real audio in headless browsers.
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: () => {},
        cancel: () => {},
        pause: () => {},
        resume: () => {},
        getVoices: () => [],
        onvoiceschanged: null,
      },
    });
  });
}

async function mockHook(
  page: Page,
  builder: (req: { messages: unknown[]; text: string }) => string,
) {
  await page.route("https://example.test/hook", async (route) => {
    const body = route.request().postDataJSON() as {
      messages: unknown[];
      text: string;
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ reply: builder(body) }),
    });
  });
}

test.describe("Chat mode", () => {
  test("home page exposes the entry button and ?mode=chat redirects", async ({
    page,
  }) => {
    await page.goto("/");
    const cta = page.getByTestId("button-chat-mode");
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByTestId("chat-empty")).toBeVisible();

    await page.goto("/?mode=chat");
    await expect(page).toHaveURL(/\/chat$/);
  });

  test("empty state guides the user to configure a webhook", async ({
    page,
  }) => {
    await page.goto("/chat");
    await expect(page.getByTestId("chat-empty")).toBeVisible();
    await expect(page.getByTestId("chat-empty-configure")).toBeVisible();
    await expect(page.getByTestId("chat-clear")).toBeDisabled();
    await expect(page.getByTestId("chat-export-json")).toBeDisabled();
    await expect(page.getByTestId("chat-export-md")).toBeDisabled();
  });

  test("dictating a final transcript posts conversation history, renders bubbles, and persists", async ({
    page,
  }) => {
    await presetWebhook(page);
    await installSpeechRecognitionMock(page);
    await mockHook(page, (req) => `Echo: ${req.text}`);

    await page.goto("/chat");
    await expect(page.getByTestId("chat-empty")).toBeVisible();

    // Start the mic via the composer button, then drive a final transcript
    // through the mocked SpeechRecognition exactly the way the browser
    // would deliver one.
    await page.getByTestId("chat-mic").click();
    await page.waitForFunction(() => {
      const w = window as unknown as {
        __speakitMock?: { instance: unknown };
      };
      return !!w.__speakitMock?.instance;
    });

    const requestPromise = page.waitForRequest(
      (r) => r.url() === "https://example.test/hook" && r.method() === "POST",
    );

    await page.evaluate(() => {
      const w = window as unknown as {
        __speakitMock: {
          emit: (o: { transcript: string; isFinal: boolean }) => void;
        };
      };
      w.__speakitMock.emit({ transcript: "Hi assistant", isFinal: true });
    });

    const req = await requestPromise;
    const body = req.postDataJSON();
    expect(body.text).toBe("Hi assistant");
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toMatchObject({
      role: "user",
      content: "Hi assistant",
    });

    // User bubble appears immediately, assistant bubble after the response.
    await expect(page.getByTestId("chat-msg-user")).toContainText(
      "Hi assistant",
    );
    await expect(page.getByTestId("chat-msg-assistant")).toContainText(
      "Echo: Hi assistant",
    );

    // Persists across reloads via localStorage.
    await page.reload();
    await expect(page.getByTestId("chat-msg-user")).toContainText(
      "Hi assistant",
    );
    await expect(page.getByTestId("chat-msg-assistant")).toContainText(
      "Echo: Hi assistant",
    );

    // localStorage record matches the rendered conversation.
    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CHAT_KEY,
    );
    const parsed = JSON.parse(stored ?? "[]") as Array<{
      role: string;
      content: string;
    }>;
    expect(parsed).toHaveLength(2);
    expect(parsed[0].role).toBe("user");
    expect(parsed[1].role).toBe("assistant");
  });

  test("a second turn includes the prior assistant reply in the messages payload", async ({
    page,
  }) => {
    await presetWebhook(page);
    await installSpeechRecognitionMock(page);
    let turn = 0;
    await mockHook(page, () => (turn++ === 0 ? "First reply" : "Second reply"));

    await page.goto("/chat");
    await page.getByTestId("chat-mic").click();
    await page.waitForFunction(() => {
      const w = window as unknown as { __speakitMock?: { instance: unknown } };
      return !!w.__speakitMock?.instance;
    });

    await page.evaluate(() => {
      const w = window as unknown as {
        __speakitMock: {
          emit: (o: { transcript: string; isFinal: boolean }) => void;
        };
      };
      w.__speakitMock.emit({ transcript: "Hello", isFinal: true });
    });
    await expect(page.getByTestId("chat-msg-assistant")).toContainText(
      "First reply",
    );

    await page.getByTestId("chat-mic").click();
    await page.waitForFunction(() => {
      const w = window as unknown as { __speakitMock?: { instance: unknown } };
      return !!w.__speakitMock?.instance;
    });

    const second = page.waitForRequest(
      (r) => r.url() === "https://example.test/hook" && r.method() === "POST",
    );
    await page.evaluate(() => {
      const w = window as unknown as {
        __speakitMock: {
          emit: (o: { transcript: string; isFinal: boolean }) => void;
        };
      };
      w.__speakitMock.emit({ transcript: "How are you?", isFinal: true });
    });
    const req = await second;
    const body = req.postDataJSON();
    expect(body.messages.map((m: { content: string }) => m.content)).toEqual([
      "Hello",
      "First reply",
      "How are you?",
    ]);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
  });

  test("clear wipes the feed and re-shows the empty state", async ({
    page,
  }) => {
    await page.addInitScript(
      ({ key, value }) => {
        window.localStorage.setItem(key, value);
      },
      {
        key: CHAT_KEY,
        value: JSON.stringify([
          { id: "u1", role: "user", content: "What time is it?", timestamp: 1 },
          {
            id: "a1",
            role: "assistant",
            content: "It is currently noon.",
            timestamp: 2,
          },
        ]),
      },
    );
    await page.goto("/chat");

    await expect(page.getByTestId("chat-msg-user")).toContainText(
      "What time is it?",
    );
    await expect(page.getByTestId("chat-msg-assistant")).toContainText(
      "It is currently noon.",
    );

    await page.getByTestId("chat-clear").click();
    await expect(page.getByTestId("chat-empty")).toBeVisible();
    await expect(page.getByTestId("chat-msg-user")).toHaveCount(0);
    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CHAT_KEY,
    );
    expect(JSON.parse(stored ?? "[]")).toHaveLength(0);
  });

  test("toolbar exposes copy / JSON / Markdown export and an auto-speak toggle", async ({
    page,
  }) => {
    await page.addInitScript(
      ({ key, value }) => {
        window.localStorage.setItem(key, value);
      },
      {
        key: CHAT_KEY,
        value: JSON.stringify([
          { id: "u1", role: "user", content: "What time is it?", timestamp: 1 },
          {
            id: "a1",
            role: "assistant",
            content: "It is currently noon.",
            timestamp: 2,
          },
        ]),
      },
    );
    await page.goto("/chat");

    await expect(page.getByTestId("chat-export-json")).toBeEnabled();
    await expect(page.getByTestId("chat-export-md")).toBeEnabled();
    await expect(page.getByTestId("chat-copy-all")).toBeEnabled();

    const toggle = page.getByTestId("chat-toggle-autospeak");
    await expect(toggle).toContainText(/Speak|Muted/);
    await toggle.click();
    await expect(toggle).toContainText(/Speak|Muted/);
  });

  test("integration guide documents the chat payload shape", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("button-integration-toggle").click();
    await page.getByTestId("tab-chat").click();
    const tab = page.getByTestId("tab-chat-content");
    await expect(tab).toContainText(/messages/);
    await expect(tab).toContainText(/role/);
    await expect(tab).toContainText(/\?mode=chat/);
  });
});
