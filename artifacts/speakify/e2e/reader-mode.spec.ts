import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

// Resolve the on-disk DOCX fixture — a real minimal Word document that
// mammoth can parse, used for the .docx upload happy path.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCX_FIXTURE = path.resolve(__dirname, "./fixtures/sample.docx");

// Build a minimal but valid EPUB 3 in memory so the test doesn't need a
// large binary fixture checked into the repo.
async function buildEpubFixture(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:test:speakit-fixture-book</dc:identifier>
    <dc:title>Speakify Test Book</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
  );
  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>TOC</title></head>
  <body>
    <nav epub:type="toc"><ol>
      <li><a href="ch1.xhtml">Opening Chapter</a></li>
      <li><a href="ch2.xhtml">The Second Chapter</a></li>
    </ol></nav>
  </body>
</html>`,
  );
  zip.file(
    "OEBPS/ch1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title></head>
<body><h1>Opening Chapter</h1><p>First chapter body content for the EPUB happy path.</p></body></html>`,
  );
  zip.file(
    "OEBPS/ch2.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>2</title></head>
<body><h1>The Second Chapter</h1><p>Second chapter body content jumping around the book.</p></body></html>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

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

  test("rejects Kindle .mobi with a convert-to-epub message", async ({
    page,
  }) => {
    await page.getByTestId("reader-file-input").setInputFiles({
      name: "novel.mobi",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("not really a mobi"),
    });
    await expect(page.getByTestId("reader-error")).toContainText(
      /Convert to EPUB/i,
    );
    await expect(page.getByTestId("book-navigator")).toHaveCount(0);
  });

  test("uploads an .epub, navigates chapters, and remembers position", async ({
    page,
  }) => {
    const epub = await buildEpubFixture();

    await page.getByTestId("reader-file-input").setInputFiles({
      name: "fixture.epub",
      mimeType: "application/epub+zip",
      buffer: epub,
    });

    // Book navigator appears with both chapters; first chapter loaded.
    await expect(page.getByTestId("book-navigator")).toBeVisible();
    await expect(page.getByTestId("book-title")).toHaveText(
      "Speakify Test Book",
    );
    await expect(page.getByTestId("input-text")).toHaveValue(
      /First chapter body content/,
    );

    // Jump to chapter 2 via Next button.
    await page.getByTestId("book-next-chapter").click();
    await expect(page.getByTestId("input-text")).toHaveValue(
      /Second chapter body content/,
    );
    await expect(page.getByTestId("book-next-chapter")).toBeDisabled();

    // Reload the page and re-upload the same EPUB — should resume at ch 2.
    await page.reload();
    await expect(page.getByTestId("reader-mode-toggle")).toBeVisible();
    await page.getByTestId("reader-file-input").setInputFiles({
      name: "fixture.epub",
      mimeType: "application/epub+zip",
      buffer: epub,
    });
    await expect(page.getByTestId("book-navigator")).toBeVisible();
    await expect(page.getByTestId("input-text")).toHaveValue(
      /Second chapter body content/,
    );
  });

  test("collapses and re-expands the card", async ({ page }) => {
    await expect(page.getByTestId("reader-url-input")).toBeVisible();
    await page.getByTestId("reader-mode-toggle").click();
    await expect(page.getByTestId("reader-url-input")).toHaveCount(0);
    await page.getByTestId("reader-mode-toggle").click();
    await expect(page.getByTestId("reader-url-input")).toBeVisible();
  });
});
