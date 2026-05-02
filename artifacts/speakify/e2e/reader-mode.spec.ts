import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve the on-disk DOCX fixture — a real minimal Word document that
// mammoth can parse, used for the .docx upload happy path.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCX_FIXTURE = path.resolve(__dirname, "./fixtures/sample.docx");

test.describe("Reader Mode", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("reader-mode-toggle")).toBeVisible();
  });

  test("uploads a .txt file and populates the textarea", async ({ page }) => {
    await page.getByTestId("reader-file-input").setInputFiles({
      name: "hello.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "The quick brown fox jumps over the lazy dog. Reader Mode txt happy path.",
      ),
    });
    await expect(page.getByTestId("input-text")).toHaveValue(
      /quick brown fox/,
    );
    await expect(page.getByTestId("reader-loaded-source")).toContainText(
      "hello",
    );
    await expect(page.getByTestId("reader-error")).toHaveCount(0);
  });

  test("uploads a .md file and populates the textarea", async ({ page }) => {
    await page.getByTestId("reader-file-input").setInputFiles({
      name: "notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Heading\n\nMarkdown body content for tests."),
    });
    await expect(page.getByTestId("input-text")).toHaveValue(
      /Markdown body content/,
    );
    await expect(page.getByTestId("reader-loaded-source")).toContainText(
      "notes",
    );
  });

  test("uploads a real .docx fixture parsed by mammoth", async ({ page }) => {
    await page.getByTestId("reader-file-input").setInputFiles(DOCX_FIXTURE);
    const ta = page.getByTestId("input-text");
    await expect(ta).toHaveValue(/Reader Mode docx fixture line one/);
    await expect(ta).toHaveValue(/Second paragraph for happy path test/);
    await expect(page.getByTestId("reader-loaded-source")).toContainText(
      "sample",
    );
    await expect(page.getByTestId("reader-error")).toHaveCount(0);
  });

  test("fetches an article URL via /api/reader/fetch (mocked)", async ({
    page,
  }) => {
    // Hermetic test: intercept the reader fetch endpoint so the test does
    // not depend on the public internet or example.com availability.
    await page.route("**/api/reader/fetch", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          title: "Hermetic Test Article",
          text: "This is a mocked article body returned by the test fixture.",
          byline: "Test Suite",
          siteName: "Reader Mode E2E",
          sourceUrl: "https://fixtures.local/article",
        }),
      });
    });
    await page
      .getByTestId("reader-url-input")
      .fill("https://fixtures.local/article");
    await page.getByTestId("reader-fetch-button").click();
    await expect(page.getByTestId("input-text")).toHaveValue(
      /mocked article body/,
    );
    await expect(page.getByTestId("reader-loaded-source")).toContainText(
      "Hermetic Test Article",
    );
    await expect(page.getByTestId("reader-error")).toHaveCount(0);
  });

  test("rejects oversized files (>10MB)", async ({ page }) => {
    // 11MB buffer — should be rejected by the client-side size guard.
    const big = Buffer.alloc(11 * 1024 * 1024, 0x61);
    await page.getByTestId("reader-file-input").setInputFiles({
      name: "huge.txt",
      mimeType: "text/plain",
      buffer: big,
    });
    await expect(page.getByTestId("reader-error")).toContainText(/too large/i);
  });

  test("collapses and re-expands the card", async ({ page }) => {
    await expect(page.getByTestId("reader-url-input")).toBeVisible();
    await page.getByTestId("reader-mode-toggle").click();
    await expect(page.getByTestId("reader-url-input")).toHaveCount(0);
    await page.getByTestId("reader-mode-toggle").click();
    await expect(page.getByTestId("reader-url-input")).toBeVisible();
  });
});
