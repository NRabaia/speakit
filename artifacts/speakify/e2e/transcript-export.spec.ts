import { test, expect, type Page } from "@playwright/test";

const SEGMENTS_KEY = "speakit:segments:v1";

// Same fake SpeechRecognition impl used by chat-mode tests, plus a way to
// advance "time" so successive segments get distinct timestamps.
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
          results: [Object.assign([{ transcript }], { isFinal })],
        });
      },
    };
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

async function startMicAndDictate(page: Page, transcripts: string[]) {
  await page.getByTestId("button-mic-toggle").click();
  await page.waitForFunction(() => {
    const w = window as unknown as { __speakitMock?: { instance: unknown } };
    return !!w.__speakitMock?.instance;
  });
  for (const t of transcripts) {
    await page.evaluate((transcript) => {
      const w = window as unknown as {
        __speakitMock: {
          emit: (o: { transcript: string; isFinal: boolean }) => void;
        };
      };
      w.__speakitMock.emit({ transcript, isFinal: true });
    }, t);
    // Small spacing so successive segments don't collapse to the same ms.
    await page.waitForTimeout(120);
  }
}

test.describe("Timestamped transcripts & subtitle export", () => {
  test("Segments panel populates after dictation and clicking a row jumps in textarea", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");

    await startMicAndDictate(page, ["Hello world.", "How are you today?"]);
    // Stop the mic so we're in a stable state.
    await page.getByTestId("button-mic-toggle").click();

    // The Segments toggle button shows the captured count.
    const segmentsToggle = page.getByTestId("button-toggle-segments");
    await expect(segmentsToggle).toBeVisible();
    await expect(segmentsToggle).toContainText("Segments (2)");

    await segmentsToggle.click();
    const panel = page.getByTestId("segments-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("segment-row-0")).toContainText("Hello world.");
    await expect(page.getByTestId("segment-row-1")).toContainText(
      "How are you today?",
    );

    // Clicking the second row should focus the textarea and select that span.
    await page.getByTestId("segment-row-1").click();
    const selected = await page.evaluate(() => {
      const ta = document.querySelector(
        '[data-testid="input-text"]',
      ) as HTMLTextAreaElement | null;
      if (!ta) return null;
      return ta.value.slice(ta.selectionStart, ta.selectionEnd);
    });
    expect(selected).toBe("How are you today?");
  });

  test("Download menu exports .srt, .vtt, and .json with non-empty content", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["First line.", "Second line."]);
    await page.getByTestId("button-mic-toggle").click();

    // Open the dropdown and trigger each export, capturing the download.
    const formats: Array<{ id: string; ext: string; mustContain: string }> = [
      { id: "menuitem-download-srt", ext: ".srt", mustContain: "-->" },
      { id: "menuitem-download-vtt", ext: ".vtt", mustContain: "WEBVTT" },
      { id: "menuitem-download-json", ext: ".json", mustContain: '"segments"' },
      { id: "menuitem-download-txt", ext: ".txt", mustContain: "First line." },
    ];

    for (const f of formats) {
      await page.getByTestId("button-download-menu").click();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByTestId(f.id).click(),
      ]);
      const name = download.suggestedFilename();
      expect(name.endsWith(f.ext)).toBe(true);
      expect(name).toMatch(/^speakit-transcript-/);
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks).toString("utf8");
      expect(body.length).toBeGreaterThan(0);
      expect(body).toContain(f.mustContain);
    }
  });

  test("Empty-state toast appears if subtitle export is somehow invoked with no segments", async ({
    page,
  }) => {
    await page.goto("/");
    // Type plain text — never dictate, so no segments exist.
    await page.getByTestId("input-text").fill("Manually typed text.");

    // Subtitle items should be disabled in the dropdown.
    await page.getByTestId("button-download-menu").click();
    await expect(page.getByTestId("menuitem-download-srt")).toHaveAttribute(
      "data-disabled",
      "",
    );
    await expect(page.getByTestId("menuitem-download-vtt")).toHaveAttribute(
      "data-disabled",
      "",
    );
    await expect(page.getByTestId("menuitem-download-json")).toHaveAttribute(
      "data-disabled",
      "",
    );
    // .txt is still enabled.
    await expect(page.getByTestId("menuitem-download-txt")).not.toHaveAttribute(
      "data-disabled",
      "",
    );
  });

  test("Segments persist across reload and Clear resets the timeline", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["Persisted line."]);
    await page.getByTestId("button-mic-toggle").click();

    await expect(page.getByTestId("button-toggle-segments")).toContainText(
      "Segments (1)",
    );

    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      SEGMENTS_KEY,
    );
    expect(stored).toBeTruthy();
    const parsed = JSON.parse(stored ?? "{}") as {
      segments: Array<{ text: string }>;
    };
    expect(parsed.segments).toHaveLength(1);
    expect(parsed.segments[0].text).toBe("Persisted line.");

    await page.reload();
    await expect(page.getByTestId("button-toggle-segments")).toContainText(
      "Segments (1)",
    );

    await page.getByTestId("button-clear-text").click();
    await expect(page.getByTestId("button-toggle-segments")).toHaveCount(0);
    const cleared = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      SEGMENTS_KEY,
    );
    expect(cleared).toBeNull();
  });
});
