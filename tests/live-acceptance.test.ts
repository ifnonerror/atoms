import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import PptxGenJS from "pptxgenjs";
import {
  liveTarget,
  checkRunVersion,
  verifyLive,
} from "../scripts/verify-live.js";

test("billable acceptance refuses absent confirmation and unsafe targets before network", async () => {
  assert.throws(() => liveTarget({}), /5-agent-runs/);
  for (const url of [
    "http://example.com",
    "https://user:secret@example.com",
    "https://example.com/subpath",
    "https://example.com/?token=secret",
  ]) {
    assert.throws(() =>
      liveTarget({
        LIVE_VERIFY_CONFIRM: "5-agent-runs",
        LIVE_VERIFY_URL: url,
      }),
    );
  }
  assert.equal(
    liveTarget({
      LIVE_VERIFY_CONFIRM: "5-agent-runs",
      LIVE_VERIFY_URL: "http://127.0.0.1:4310",
    }),
    "http://127.0.0.1:4310",
  );
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async () => {
    throw Error("must not call network");
  };
  try {
    await assert.rejects(verifyLive({}), /5-agent-runs/);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});

test("acceptance checks immutable lineage, not just succeeded status", () => {
  const run = {
    id: "run",
    project_id: "p",
    status: "succeeded",
    result_version: "v",
  };
  const version = {
    id: "v",
    project_id: "p",
    run_id: "run",
    parent_id: "old",
    artifact: {
      kind: "web_app",
      schemaVersion: 1,
      title: "Fixture, not AI",
      html: "<main>hello</main>",
      css: "",
      js: "",
    },
  };
  assert.equal(checkRunVersion(run, version, "p", "old").kind, "web_app");
  assert.throws(
    () => checkRunVersion(run, version, "p", "wrong"),
    /lost its base/,
  );
  assert.throws(() =>
    checkRunVersion(run, { ...version, run_id: "different" }, "p", "old"),
  );
});

test("API acceptance harness exercises five calls and native PPTX, reports manual gates unverified (non-AI mock)", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "forma-live-harness-"));
  const oldFetch = globalThis.fetch;
  const projects = new Map<string, any>(),
    runs = new Map<string, any>(),
    versions = new Map<string, any>();
  let failureMode = false;
  let count = 0,
    sessionCount = 0,
    pptx: Buffer;
  const p = new PptxGenJS();
  for (let i = 0; i < 4; i++)
    p.addSlide().addText("Editable harness fixture", {
      x: 1,
      y: 1,
      w: 5,
      h: 1,
    });
  pptx = Buffer.from((await p.write({ outputType: "nodebuffer" })) as Buffer);
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input)),
      route = url.pathname;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const headers = new Headers(init?.headers);
    const reply = (data: unknown, status = 200, h = {}) =>
      new Response(JSON.stringify(data), { status, headers: h });
    if (route === "/api/config") return reply({ modelReady: true });
    if (route === "/api/session")
      return reply({ ok: true }, 200, {
        "Set-Cookie": `atoms_session=session${++sessionCount}; HttpOnly`,
      });
    if (route === "/api/projects") {
      const id = `project${projects.size}`;
      projects.set(id, {
        id,
        kind: body.kind,
        revision: 0,
        current_version: null,
        artifact: null,
      });
      return reply({ id });
    }
    const parts = route.split("/");
    const project = projects.get(parts[3]);
    if (parts[2] === "projects" && parts.length === 4) {
      if (headers.get("Cookie") === "atoms_session=session2")
        return reply({}, 404);
      return reply(project);
    }
    if (parts[4] === "data") {
      if (init?.method === "PUT") project.data = body;
      return reply(project.data);
    }
    if (parts[4] === "attachments") return reply({ id: "attachment" });
    if (parts[2] === "attachments")
      return reply({ status: "ready", normalized: { warnings: [] } });
    if (parts[4] === "runs") {
      count++;
      if (failureMode) {
        const failed = {
          id: "failed-run",
          project_id: project.id,
          status: "failed",
          result_version: null,
        };
        runs.set(failed.id, failed);
        return reply(failed);
      }
      assert.equal(body.baseRevision, project.revision);
      const id = `run${count}`,
        vid = `version${count}`;
      const artifact =
        project.kind === "web_app"
          ? {
              kind: "web_app",
              schemaVersion: 1,
              title: "NonAI fixture",
              html: "<main>tasks</main>",
              css: "",
              js: "",
            }
          : {
              kind: "slides",
              schemaVersion: 1,
              title: "NonAI fixture",
              theme: {
                name: "mock",
                background: count === 5 ? "#111D32" : "#FAF8F2",
                foreground: "#FFFFFF",
                accent: "#FFFFFF",
              },
              slides: Array.from({ length: 4 }, (_, i) => ({
                id: `slide${i}`,
                layout: "bullets",
                title: count === 5 && i === 0 ? "森野增长复盘" : "指标",
                body: ["42万元 120家 87%"],
                secondary: [],
              })),
            };
      versions.set(vid, {
        id: vid,
        run_id: id,
        project_id: project.id,
        parent_id: project.current_version,
        artifact,
      });
      runs.set(id, {
        id,
        project_id: project.id,
        status: "succeeded",
        result_version: vid,
      });
      Object.assign(project, {
        current_version: vid,
        artifact,
        revision: project.revision + 1,
      });
      return reply(runs.get(id));
    }
    if (parts[2] === "runs") return reply(runs.get(parts[3]));
    if (parts[2] === "versions" && parts[4] === "exports")
      return reply({ id: "export" });
    if (parts[2] === "versions") return reply(versions.get(parts[3]));
    if (parts[2] === "exports" && parts[4] === "download")
      return new Response(new Uint8Array(pptx));
    if (parts[2] === "exports")
      return reply({
        status: "succeeded",
        version_id: "version5",
        warnings: ["font warning"],
      });
    throw Error(`Unexpected harness request ${route}`);
  };
  try {
    const { report, out } = await verifyLive(
      {
        LIVE_VERIFY_URL: "https://mock.example",
        LIVE_VERIFY_CONFIRM: "5-agent-runs",
      },
      tmp,
    );
    assert.equal(count, 5);
    assert.equal(report.status, "api_checks_passed_manual_acceptance_required");
    assert.equal(report.generationAttempts, 5);
    failureMode = true;
    const before = count;
    await assert.rejects(
      verifyLive(
        {
          LIVE_VERIFY_URL: "https://mock.example",
          LIVE_VERIFY_CONFIRM: "5-agent-runs",
        },
        tmp,
      ),
      /terminal failed; no automatic paid retry/,
    );
    assert.equal(
      count,
      before + 1,
      "terminal model failure must not automatically retry",
    );
    assert.ok(report.unverified.length >= 6);
    const storedReports = await Promise.all(
      (await readdir(tmp)).map(async (folder) =>
        JSON.parse(
          await readFile(path.join(tmp, folder, "report.json"), "utf8"),
        ),
      ),
    );
    const failedReport = storedReports.find(
      (r) => r.status === "failed_or_incomplete",
    );
    assert.equal(failedReport.generationAttempts, 1);
    assert.equal(failedReport.steps.at(-1).pendingRunId, "failed-run");
    assert.equal(failedReport.steps.at(-1).status, "failed");
    const serialized = await readFile(path.join(out, "report.json"), "utf8");
    assert.ok(!serialized.includes("session1"));
    assert.equal(
      (await readFile(path.join(out, "edited-deck.pptx"))).length,
      pptx.length,
    );
  } finally {
    globalThis.fetch = oldFetch;
    await rm(tmp, { recursive: true, force: true });
  }
});
