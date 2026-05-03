#!/usr/bin/env node
// Regression check for /api/tts streaming: long text must produce >10
// chunks delivered over a SINGLE request (one rate-limit slot), with
// the first chunk reaching the client well before synthesis completes.
//
// Usage:  node scripts/test-tts-stream.mjs [base-url]
//   base-url defaults to http://localhost:8080
//
// Requires the OpenAI integration to be configured on the target
// server. Exits non-zero on failure.

const base = process.argv[2] || "http://localhost:8080";
const text =
  "This is a sentence used to verify long-text streaming behavior. ".repeat(
    55,
  );

const t0 = Date.now();
const res = await fetch(`${base}/api/tts`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Speakit-Client": "1",
    Accept: "application/x-ndjson",
    Origin: base,
  },
  body: JSON.stringify({ text, voice: "alloy" }),
});
console.log("status:", res.status, "ct:", res.headers.get("content-type"));
if (!res.ok) {
  console.error(await res.text());
  process.exit(1);
}

const reader = res.body.getReader();
const decoder = new TextDecoder();
let buf = "";
let total = 0;
let received = 0;
let firstChunkAt = null;
let totalBytes = 0;
let sawDone = false;
let sawError = null;

const drain = () => {
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === "meta") total = msg.total;
    else if (msg.type === "chunk") {
      received++;
      if (firstChunkAt === null) firstChunkAt = Date.now() - t0;
      totalBytes += atob(msg.audio).length;
    } else if (msg.type === "done") sawDone = true;
    else if (msg.type === "error") sawError = msg.message;
  }
};

while (true) {
  const { done, value } = await reader.read();
  if (value) buf += decoder.decode(value, { stream: true });
  drain();
  if (done) {
    buf += decoder.decode();
    drain();
    break;
  }
}

const elapsed = Date.now() - t0;
console.log({ total, received, firstChunkAt, totalBytes, sawDone, sawError, elapsed });

if (sawError) process.exit(2);
if (received !== total) {
  console.error("FAIL: missing chunks");
  process.exit(3);
}
if (total < 11) {
  console.error("FAIL: expected >10 chunks, got", total);
  process.exit(4);
}
if (firstChunkAt === null || firstChunkAt > 8000) {
  console.error("FAIL: first chunk too slow:", firstChunkAt, "ms");
  process.exit(5);
}
if (totalBytes < 100_000) {
  console.error("FAIL: total audio bytes suspiciously small:", totalBytes);
  process.exit(6);
}
console.log("PASS");
