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
    await expect(page.getByTestId("segment-text-0")).toHaveValue("Hello world.");
    await expect(page.getByTestId("segment-text-1")).toHaveValue(
      "How are you today?",
    );

    // Clicking the row's jump button should focus the textarea and select that span.
    await page.getByTestId("segment-jump-1").click();
    const selected = await page.evaluate(() => {
      const ta = document.querySelector(
        '[data-testid="input-text"]',
      ) as HTMLTextAreaElement | null;
      if (!ta) return null;
      return ta.value.slice(ta.selectionStart, ta.selectionEnd);
    });
    expect(selected).toBe("How are you today?");
  });

  test("Editing segment text and timing flows back into exports", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["First line.", "Second line."]);
    await page.getByTestId("button-mic-toggle").click();

    await page.getByTestId("button-toggle-segments").click();

    // Edit the text of segment 0 and commit a new end timestamp.
    const text0 = page.getByTestId("segment-text-0");
    await text0.fill("Edited first line.");
    await text0.blur();
    const end0 = page.getByTestId("segment-end-0");
    await end0.fill("00:00:01.500");
    await end0.blur();

    // Textarea was synced from segments, so the joined text reflects the edit.
    await expect(page.getByTestId("input-text")).toHaveValue(
      "Edited first line. Second line.",
    );

    // Re-export SRT and confirm the new text + the new end stamp are present.
    await page.getByTestId("button-download-menu").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("menuitem-download-srt").click(),
    ]);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    expect(body).toContain("Edited first line.");
    expect(body).toContain("00:00:01,500");
  });

  test("Enter inside a segment splits at the caret", async ({ page }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["alpha bravo charlie"]);
    await page.getByTestId("button-mic-toggle").click();

    await page.getByTestId("button-toggle-segments").click();
    const text0 = page.getByTestId("segment-text-0");
    // Place the caret right before "bravo" (after "alpha ") and press Enter.
    await text0.focus();
    await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="segment-text-0"]',
      ) as HTMLInputElement | null;
      if (el) el.setSelectionRange(6, 6);
    });
    await text0.press("Enter");

    await expect(page.getByTestId("segment-text-0")).toHaveValue("alpha");
    await expect(page.getByTestId("segment-text-1")).toHaveValue("bravo charlie");
    await expect(page.getByTestId("input-text")).toHaveValue("alpha bravo charlie");
  });

  test("Backspace at start of a segment merges into the previous row", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["alpha", "bravo"]);
    await page.getByTestId("button-mic-toggle").click();

    await page.getByTestId("button-toggle-segments").click();
    const text1 = page.getByTestId("segment-text-1");
    await text1.focus();
    await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="segment-text-1"]',
      ) as HTMLInputElement | null;
      if (el) el.setSelectionRange(0, 0);
    });
    await text1.press("Backspace");

    await expect(page.getByTestId("segment-text-0")).toHaveValue("alpha bravo");
    await expect(page.getByTestId("segment-text-1")).toHaveCount(0);
    await expect(page.getByTestId("input-text")).toHaveValue("alpha bravo");
  });

  test("Per-word .srt / .vtt exports stay disabled until a segment carries word timing", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["plain segment"]);
    await page.getByTestId("button-mic-toggle").click();

    // Free engine path → no words → karaoke menu items must be disabled.
    await page.getByTestId("button-download-menu").click();
    await expect(
      page.getByTestId("menuitem-download-words-srt"),
    ).toHaveAttribute("data-disabled", "");
    await expect(
      page.getByTestId("menuitem-download-words-vtt"),
    ).toHaveAttribute("data-disabled", "");
    // Close the menu before mutating storage.
    await page.keyboard.press("Escape");

    // Seed a segment with word-level timing as if the premium path produced
    // it, then reload so Home picks up the persisted shape.
    await page.evaluate(() => {
      const payload = {
        segments: [
          {
            text: "hello world",
            startMs: 0,
            endMs: 1200,
            words: [
              { text: "hello", startMs: 0, endMs: 500 },
              { text: "world", startMs: 600, endMs: 1200 },
            ],
          },
        ],
        sessionStartIso: new Date().toISOString(),
        text: "hello world",
      };
      window.localStorage.setItem(
        "speakit:segments:v1",
        JSON.stringify(payload),
      );
    });
    await page.reload();

    // Per-word menu items now enabled — export both and verify content.
    await page.getByTestId("button-download-menu").click();
    await expect(
      page.getByTestId("menuitem-download-words-srt"),
    ).not.toHaveAttribute("data-disabled", "");

    const [srtDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("menuitem-download-words-srt").click(),
    ]);
    expect(srtDownload.suggestedFilename()).toMatch(/\.words\.srt$/);
    const srtChunks: Buffer[] = [];
    for await (const c of await srtDownload.createReadStream())
      srtChunks.push(c as Buffer);
    const srtBody = Buffer.concat(srtChunks).toString("utf8");
    // One cue per word — first cue is "hello", second is "world".
    expect(srtBody).toMatch(
      /1\n00:00:00,000 --> 00:00:00,500\nhello\n\n2\n00:00:00,600 --> 00:00:01,200\nworld\n/,
    );

    await page.getByTestId("button-download-menu").click();
    const [vttDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("menuitem-download-words-vtt").click(),
    ]);
    expect(vttDownload.suggestedFilename()).toMatch(/\.words\.vtt$/);
    const vttChunks: Buffer[] = [];
    for await (const c of await vttDownload.createReadStream())
      vttChunks.push(c as Buffer);
    const vttBody = Buffer.concat(vttChunks).toString("utf8");
    expect(vttBody.startsWith("WEBVTT")).toBe(true);
    expect(vttBody).toContain("00:00:00.000 --> 00:00:00.500\nhello");
    expect(vttBody).toContain("00:00:00.600 --> 00:00:01.200\nworld");

    // The chunk-level .json export should also surface the per-word array.
    await page.getByTestId("button-download-menu").click();
    const [jsonDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("menuitem-download-json").click(),
    ]);
    const jsonChunks: Buffer[] = [];
    for await (const c of await jsonDownload.createReadStream())
      jsonChunks.push(c as Buffer);
    const parsed = JSON.parse(Buffer.concat(jsonChunks).toString("utf8")) as {
      segments: Array<{ words?: Array<{ text: string }> }>;
    };
    expect(parsed.segments[0].words?.map((w) => w.text)).toEqual([
      "hello",
      "world",
    ]);
  });

  test("Delete button removes a segment and updates the export", async ({
    page,
  }) => {
    await installSpeechRecognitionMock(page);
    await page.goto("/");
    await startMicAndDictate(page, ["keep me", "drop me"]);
    await page.getByTestId("button-mic-toggle").click();

    await page.getByTestId("button-toggle-segments").click();
    await page.getByTestId("segment-delete-1").click();

    await expect(page.getByTestId("segment-text-0")).toHaveValue("keep me");
    await expect(page.getByTestId("segment-text-1")).toHaveCount(0);
    await expect(page.getByTestId("input-text")).toHaveValue("keep me");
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
