import { test, expect, type Page } from "@playwright/test";

// E2E coverage for Task #6 — Premium AI voices, Whisper STT, MP3 export.
// All upstream calls are mocked so the suite is hermetic and doesn't burn
// OpenAI credits or require the integration to be provisioned in CI.

const STORAGE_KEY = "speakit:settings:v1";

// A tiny valid MP3 (silence) — enough that <audio> can read metadata.
// Generated once with `ffmpeg -f lavfi -i anullsrc -t 0.05 -ac 1 -ar 24000 -b:a 32k out.mp3 | base64`.
const TINY_MP3_B64 =
  "//tQxAADB8wlLHWHgAg7BSn/N4ABAAAAAAB7gMzMzMzcDAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

async function mockOpenAiStatus(page: Page, enabled: boolean) {
  await page.route("**/api/openai/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ enabled }),
    });
  });
}

async function mockTts(page: Page) {
  await page.route("**/api/tts", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "audio/mpeg",
      body: Buffer.from(TINY_MP3_B64, "base64"),
    });
  });
}

test.describe("Premium AI features (Task #6)", () => {
  test.beforeEach(async ({ page }) => {
    // Start with no persisted settings so each test exercises the off→on path.
    await page.addInitScript((key) => {
      try {
        window.localStorage.removeItem(key);
      } catch {}
    }, STORAGE_KEY);
  });

  test("premium voice toggle swaps the dropdown, plays MP3, exposes download, persists across reload", async ({
    page,
  }) => {
    await mockOpenAiStatus(page, true);
    await mockTts(page);
    await page.goto("/");

    // Initial state: free dropdown visible, no AI badge, no missing banner.
    await expect(page.getByTestId("switch-ai-voice")).toBeVisible();
    await expect(page.getByTestId("badge-ai-active")).toHaveCount(0);
    await expect(page.getByTestId("banner-ai-missing")).toHaveCount(0);
    await expect(page.getByTestId("select-ai-voice")).toHaveCount(0);

    await page
      .getByTestId("input-text")
      .fill("Premium voice end-to-end test");

    // Flip the toggle on — badge appears, AI dropdown replaces native one.
    await page.getByTestId("switch-ai-voice").click();
    await expect(page.getByTestId("badge-ai-active")).toContainText("AI voice");
    await expect(page.getByTestId("select-ai-voice")).toBeVisible();

    // Play kicks the (mocked) /api/tts and reveals the MP3 download button.
    const ttsRequest = page.waitForResponse(
      (r) => r.url().includes("/api/tts") && r.status() === 200,
    );
    await page.getByTestId("button-play").click();
    const res = await ttsRequest;
    expect(res.headers()["content-type"]).toMatch(/audio\/mpeg/);
    await expect(page.getByTestId("button-download-mp3")).toBeVisible();

    // Reload — toggle and badge persist via localStorage.
    await page.reload();
    await expect(page.getByTestId("switch-ai-voice")).toBeChecked();
    await expect(page.getByTestId("badge-ai-active")).toContainText("AI voice");
  });

  test("high-accuracy dictation toggle persists and updates the badge", async ({
    page,
  }) => {
    await mockOpenAiStatus(page, true);
    await page.goto("/");

    const dict = page.getByTestId("switch-ai-dictation");
    await expect(dict).toBeVisible();
    await expect(dict).not.toBeChecked();

    await dict.click();
    await expect(page.getByTestId("badge-ai-active")).toContainText(
      "AI dictation",
    );

    await page.reload();
    await expect(page.getByTestId("switch-ai-dictation")).toBeChecked();
    await expect(page.getByTestId("badge-ai-active")).toContainText(
      "AI dictation",
    );
  });

  test("missing-integration banner appears when /openai/status is disabled and 'Use free' resets the toggles", async ({
    page,
  }) => {
    await mockOpenAiStatus(page, false);
    await page.goto("/");

    // No banner until a premium toggle is on.
    await expect(page.getByTestId("banner-ai-missing")).toHaveCount(0);

    await page.getByTestId("switch-ai-voice").click();
    await expect(page.getByTestId("banner-ai-missing")).toBeVisible();
    await expect(page.getByTestId("banner-ai-missing")).toContainText(
      /OpenAI integration/i,
    );

    await page.getByTestId("button-disable-premium").click();
    await expect(page.getByTestId("banner-ai-missing")).toHaveCount(0);
    await expect(page.getByTestId("switch-ai-voice")).not.toBeChecked();
  });

  test("Premium docs tab documents the multipart STT contract and OpenAI voices", async ({
    page,
  }) => {
    await mockOpenAiStatus(page, true);
    await page.goto("/");

    await page.getByTestId("button-integration-toggle").click();
    await page.getByTestId("tab-premium").click();

    // Premium tab content should mention every voice, Whisper, and the
    // multipart curl form. The raw `--data-binary` form must be gone.
    const tabPanel = page.locator('[role="tabpanel"][data-state="active"]');
    for (const v of ["alloy", "echo", "fable", "onyx", "nova", "shimmer"]) {
      await expect(tabPanel).toContainText(v);
    }
    await expect(tabPanel).toContainText(/whisper|gpt-4o-mini-transcribe/i);
    await expect(tabPanel).toContainText('-F "file=@recording.webm');
    await expect(tabPanel).not.toContainText("--data-binary");
  });
});

// Hermetic API tests against the real api-server — verify the server enforces
// the premium contract (multipart STT, MP3 TTS) without involving the browser
// UI. The api-server is started by the workspace's `API Server` workflow.
test.describe("Premium API contract", () => {
  const ORIGIN = "http://localhost:5173";
  const HEADERS = {
    "X-Speakit-Client": "1",
    Origin: ORIGIN,
  };

  test("/api/stt rejects raw audio bodies with 415", async ({ request }) => {
    const res = await request.post("/api/stt", {
      headers: { ...HEADERS, "Content-Type": "audio/webm" },
      data: Buffer.from(TINY_MP3_B64, "base64"),
    });
    expect(res.status()).toBe(415);
  });

  test("/api/stt accepts a multipart 'file' part and returns JSON", async ({
    request,
  }) => {
    const res = await request.post("/api/stt", {
      headers: HEADERS,
      multipart: {
        file: {
          name: "tiny.mp3",
          mimeType: "audio/mpeg",
          buffer: Buffer.from(TINY_MP3_B64, "base64"),
        },
        language: "en",
      },
    });
    // 200 (real Whisper response) or 502 (upstream rejection of the silent
    // fixture) — both prove the multipart contract is in place. We only fail
    // on contract-level errors (400/415).
    expect([200, 502]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json();
      expect(body).toHaveProperty("text");
      expect(body).toHaveProperty("language");
    }
  });

  test("/api/openai/status returns an `enabled` boolean", async ({
    request,
  }) => {
    const res = await request.get("/api/openai/status", { headers: HEADERS });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(typeof body.enabled).toBe("boolean");
  });
});
