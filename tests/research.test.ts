import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertPublicHttpUrl,
  deriveResearchQueries,
  extractReadableHtml,
  parseBingRss,
  researchPrompt,
  runDeepResearch,
  selectEvidence,
} from "../src/research.js";

const feed = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Research</title>
  <item>
    <title>Official source &amp; data</title>
    <link>https://example.com/article</link>
    <description><![CDATA[<b>Published evidence</b> with a useful dataset.]]></description>
    <pubDate>Sun, 06 Dec 2026 01:00:00 GMT</pubDate>
  </item>
</channel></rss>`;

test("research search parses RSS metadata and strips result HTML", () => {
  const hits = parseBingRss(feed);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].title, "Official source & data");
  assert.equal(hits[0].url, "https://example.com/article");
  assert.equal(hits[0].snippet, "Published evidence with a useful dataset.");
  assert.equal(hits[0].publishedAt, "2026-12-06T01:00:00.000Z");
});

test("research extraction removes executable markup and preserves article evidence", () => {
  const page = `<!doctype html><html><head><title>Research title</title></head>
    <body><nav>Navigation</nav><main><h1>Finding</h1>
    <p>The measured result is 42 percent in the original evaluation.</p>
    <script>stealCredentials()</script></main></body></html>`;
  const extracted = extractReadableHtml(page);
  assert.equal(extracted.title, "Research title");
  assert.match(extracted.text, /measured result is 42 percent/);
  assert.ok(!extracted.text.includes("stealCredentials"));
});

test("research rejects local and private source addresses", async () => {
  await assert.rejects(
    () => assertPublicHttpUrl("http://127.0.0.1/private"),
    /私有网络/,
  );
  await assert.rejects(
    () =>
      assertPublicHttpUrl("https://internal.example/page", (async () => [
        { address: "10.0.0.8", family: 4 },
      ]) as any),
    /私有网络/,
  );
  const allowed = await assertPublicHttpUrl(
    "https://example.com/page",
    (async () => [{ address: "93.184.216.34", family: 4 }]) as any,
  );
  assert.equal(allowed.hostname, "example.com");
});

test("research selects query-relevant evidence and derives focused queries", () => {
  const text =
    "A general introduction is provided here for the study. " +
    "The optimizer reduced validation loss by twelve percent in the controlled run. " +
    "Unrelated background text appears at the end of this page.";
  const evidence = selectEvidence(text, "optimizer validation loss");
  assert.equal(evidence.length >= 1, true);
  assert.match(evidence[0], /optimizer reduced validation loss/);
  const queries = deriveResearchQueries("请研究 OPAL 优化器并制作一份 PPT");
  assert.ok(queries[0].includes("OPAL"));
  assert.ok(!queries.some((query) => /PPT/.test(query)));
});

test("deep research fetches sources and produces citable evidence", async () => {
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("https://www.bing.com/search")) {
      return new Response(feed, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }
    if (url === "https://example.com/article") {
      return new Response(
        `<html><head><title>Measured evidence</title></head><body><main>
          <p>The controlled evaluation reports a twelve percent improvement.</p>
          <p>This sentence provides context rather than a claim and explains how the experiment was scoped for reproducibility.</p>
          <p>Additional methodology notes describe the baseline, sample and evaluation protocol in enough detail for readers to audit the result.</p>
          <script>malicious()</script>
        </main></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const result = await runDeepResearch("研究优化器的验证结果", {
    fetchImpl,
    resolveHost: (async () => [{ address: "93.184.216.34", family: 4 }]) as any,
    maxQueries: 1,
    maxSources: 1,
  });
  assert.equal(result.status, "complete");
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].id, "S1");
  assert.match(result.sources[0].evidence.join(" "), /twelve percent/);
  assert.match(researchPrompt(result), /\[S1\]/);
  assert.ok(!researchPrompt(result).includes("malicious()"));
});
