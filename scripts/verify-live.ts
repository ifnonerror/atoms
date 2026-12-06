/** Opt-in, potentially billable API acceptance. Never imported by the application. */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Artifact } from "../src/schema.js";
import { checkPptxPackage } from "../src/pptx-package.js";

export function liveTarget(env: NodeJS.ProcessEnv) {
  if (env.LIVE_VERIFY_CONFIRM !== "5-agent-runs")
    throw Error(
      "Requires LIVE_VERIFY_CONFIRM=5-agent-runs; may incur up to 30 model requests across five DSH tasks (six each). No automatic transport retries.",
    );
  if (!env.LIVE_VERIFY_URL)
    throw Error(
      "LIVE_VERIFY_URL must identify the running workbench, not a model endpoint",
    );
  const url = new URL(env.LIVE_VERIFY_URL);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !(url.protocol === "https:" || (local && url.protocol === "http:"))
  )
    throw Error(
      "Use a credential-free HTTPS origin (HTTP is allowed only on loopback)",
    );
  return url.origin;
}

export function checkRunVersion(
  run: any,
  version: any,
  project: string,
  parent: string | null,
) {
  assert.equal(run.status, "succeeded", "generation did not succeed");
  assert.equal(run.project_id, project);
  assert.ok(run.result_version);
  assert.equal(version.id, run.result_version);
  assert.equal(version.run_id, run.id);
  assert.equal(version.project_id, project);
  assert.equal(
    version.parent_id,
    parent,
    "continued edit lost its base version",
  );
  return Artifact.parse(version.artifact);
}

export async function verifyLive(
  env: NodeJS.ProcessEnv = process.env,
  outputRoot = path.resolve(".data", "live-acceptance"),
) {
  const origin = liveTarget(env); // Fail before creating files, sessions or making requests.
  const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const out = path.resolve(outputRoot, stamp);
  await mkdir(out, { recursive: true });
  const report: any = {
    startedAt: new Date().toISOString(),
    origin,
    scope:
      "Operator-selected API workflow; provider authenticity and billing require account-side confirmation",
    status: "incomplete",
    generationAttempts: 0,
    steps: [],
    unverified: [
      "Generated web runtime and retained behavior after edits",
      "Browser sandbox projectData integration and refresh",
      "390px and desktop visuals",
      "Slide playback and content quality",
      "PowerPoint open/edit/save and preview parity",
      "Independent public visitor and public source delivery",
    ],
  };
  let cookie = "";
  async function request(
    route: string,
    init: RequestInit = {},
    anonymous = false,
  ) {
    assert.ok(route.startsWith("/api/"));
    const headers = new Headers(init.headers);
    headers.set("Origin", origin);
    if (!anonymous && cookie) headers.set("Cookie", cookie);
    const response = await fetch(origin + route, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    if (route === "/api/session" && !anonymous) {
      const match = response.headers
        .get("set-cookie")
        ?.match(/(?:^|,\s*)atoms_session=([^;]+)/);
      if (match) cookie = `atoms_session=${match[1]}`;
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    if (reader)
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          length += next.value.byteLength;
          if (length > 50 * 1024 * 1024) {
            await reader.cancel();
            throw Error("Acceptance response exceeds 50MB");
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
    const bytes = Buffer.concat(chunks);
    if (!response.ok)
      throw Error(`${init.method || "GET"} ${route}: HTTP ${response.status}`);
    return { bytes, response };
  }
  async function json(route: string, body?: unknown, method?: string) {
    const { bytes } = await request(
      route,
      body === undefined
        ? {}
        : {
            method: method || "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    return JSON.parse(bytes.toString());
  }
  async function poll(route: string, done: (value: any) => boolean) {
    const deadline = Date.now() + 240000;
    while (true) {
      const value = await json(route);
      if (["failed", "interrupted", "conflicted"].includes(value.status))
        throw Error(
          `${route}: terminal ${value.status}; no automatic paid retry`,
        );
      if (done(value)) return value;
      if (Date.now() >= deadline)
        throw Error(
          `${route}: observation timed out; task may still be running; do not blindly retry`,
        );
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }
  async function step(label: string, work: () => Promise<unknown>) {
    console.log(label);
    const start = Date.now();
    const entry: any = { label, status: "running" };
    report.steps.push(entry);
    try {
      entry.evidence = await work();
      entry.status = "passed";
    } catch (error) {
      entry.status = "failed";
      throw error;
    } finally {
      entry.elapsedMs = Date.now() - start;
    }
  }
  async function generate(
    project: string,
    prompt: string,
    filename: string,
    extras: any = {},
  ) {
    const before = await json(`/api/projects/${project}`);
    // Record the attempt before dispatch: a network error can leave a charged task running.
    assert.ok(
      report.generationAttempts < 5,
      "Acceptance must not exceed five potentially billable dispatches",
    );
    report.generationAttempts++;
    const run = await json(`/api/projects/${project}/runs`, {
      prompt,
      attachments: [],
      baseRevision: before.revision,
      idempotencyKey: randomUUID(),
      ...extras,
    });
    report.steps.at(-1).pendingRunId = run.id;
    const finished = await poll(
      `/api/runs/${run.id}`,
      (r) => r.status === "succeeded",
    );
    const saved = await json(`/api/versions/${finished.result_version}`);
    const artifact = checkRunVersion(
      finished,
      saved,
      project,
      before.current_version,
    );
    await writeFile(path.join(out, filename), JSON.stringify(saved, null, 2), {
      mode: 0o600,
    });
    return {
      artifact,
      version: saved.id,
      parent: saved.parent_id,
      run: run.id,
    };
  }
  try {
    await step(
      "Preflight and private anonymous session (no model request)",
      async () => {
        const config = await json("/api/config");
        assert.equal(
          config.modelReady,
          true,
          "Server model configuration is not ready; not proof of provider connectivity",
        );
        await json("/api/session", {});
        assert.ok(cookie, "No anonymous session cookie returned");
        return {
          config,
          transport: "server configured; real dispatch still to be verified",
        };
      },
    );
    const web = await json("/api/projects", {
      kind: "web_app",
      title: `Acceptance task board ${stamp.slice(0, 10)}`,
    });
    const slides = await json("/api/projects", {
      kind: "slides",
      title: `Attachment-grounded deck ${stamp.slice(0, 10)}`,
    });
    report.projects = { web: web.id, slides: slides.id };
    let initial: any, latest: any;
    await step("Generate useful web app", async () => {
      initial = await generate(
        web.id,
        "制作中文任务清单应用，支持添加、完成、删除任务，输入验证和空状态。使用 window.projectData 的 get/set 保存 tasks，异步加载恢复数据。不要使用 localStorage 或网络。界面精致且兼容手机。",
        "web-1.json",
      );
      assert.equal(initial.artifact.kind, "web_app");
      return {
        version: initial.version,
        run: initial.run,
        browserChecks: "not_run",
      };
    });
    const dataKey = "acceptance-sentinel";
    const sentinel = {
      marker: randomUUID(),
      source: "API persistence sentinel, not generated app behavior",
    };
    await json(
      `/api/projects/${web.id}/data/${dataKey}`,
      { value: sentinel },
      "PUT",
    );
    for (const [index, prompt] of [
      "保留添加、完成、删除和持久化，增加全部/未完成/已完成筛选，并显示剩余任务数。",
      "保留现有功能，增加任务文本编辑；改成精致深色主题，保持移动端可用。",
    ].entries())
      await step(`Continued web edit ${index + 1}`, async () => {
        latest = await generate(web.id, prompt, `web-${index + 2}.json`);
        assert.equal(latest.artifact.kind, "web_app");
        assert.notEqual(latest.version, initial.version);
        const data = await json(`/api/projects/${web.id}/data/${dataKey}`);
        assert.deepEqual(data.value, sentinel);
        const old = await json(`/api/versions/${initial.version}`);
        assert.deepEqual(
          old.artifact,
          initial.artifact,
          "initial version mutated",
        );
        return {
          version: latest.version,
          parent: latest.parent,
          run: latest.run,
          sentinel:
            "API data preserved; does not prove generated app SDK usage",
          behavior: "not_run",
        };
      });
    let attachment: string;
    await step("Upload and parse grounding document", async () => {
      const source =
        "# 森野试运营周报\n周期：2026年11月。收入42万元，付费客户120家，续费率87%。\n风险：移动端加载慢；下周优先压缩首屏资源，其次优化付费引导。\n这只是验收参考资料，不代表真实商业数据。";
      const form = new FormData();
      form.append(
        "file",
        new Blob([source], { type: "text/markdown" }),
        "acceptance-source.md",
      );
      const result = await request(`/api/projects/${slides.id}/attachments`, {
        method: "POST",
        body: form,
      });
      attachment = JSON.parse(result.bytes.toString()).id;
      const parsed = await poll(
        `/api/attachments/${attachment}`,
        (a) => a.status === "ready",
      );
      await writeFile(path.join(out, "attachment-source.md"), source, {
        mode: 0o600,
      });
      return {
        id: attachment,
        status: parsed.status,
        warnings: parsed.normalized?.warnings,
      };
    });
    let deck: any;
    await step(
      "Generate slides grounded in actual uploaded attachment",
      async () => {
        deck = await generate(
          slides.id,
          "根据所选周报附件制作4页中文汇报：封面、核心指标、风险与下周计划、总结。准确保留收入、客户数、续费率，不编造数据。内容简洁，避免溢出。",
          "slides-1.json",
          { attachments: [attachment!], themeId: "paper" },
        );
        assert.equal(deck.artifact.kind, "slides");
        assert.equal(
          deck.artifact.slides.length,
          4,
          "Requested four-slide source deck was not produced",
        );
        const visible = deck.artifact.slides
          .map((s: any) =>
            [
              s.title,
              ...s.body,
              ...s.secondary,
              ...(s.table ? [s.table.columns, ...s.table.rows].flat() : []),
            ].join(" "),
          )
          .join(" ");
        for (const fact of ["42", "120", "87"])
          assert.ok(
            visible.includes(fact),
            `Missing visible source fact ${fact}; this check does not establish semantic accuracy`,
          );
        return {
          version: deck.version,
          run: deck.run,
          grounding:
            "Three numeric strings present in visible text; semantic review required",
        };
      },
    );
    await step(
      "Edit deck, pin export and inspect editable PPTX package",
      async () => {
        const edited = await generate(
          slides.id,
          "保留全部指标和其余页面，只把第一页标题改为“森野增长复盘”，保持4页。",
          "slides-2.json",
          { themeId: "midnight" },
        );
        assert.equal(edited.artifact.kind, "slides");
        assert.equal(edited.artifact.slides[0].title, "森野增长复盘");
        assert.equal(edited.artifact.slides.length, 4);
        assert.equal(edited.artifact.theme.background, "#111D32");
        assert.deepEqual(
          edited.artifact.slides.map((s: any) => s.id),
          deck.artifact.slides.map((s: any) => s.id),
          "Title edit changed stable slide identities/order",
        );
        assert.deepEqual(
          edited.artifact.slides.slice(1),
          deck.artifact.slides.slice(1),
          "Title-only edit changed other slides",
        );
        assert.deepEqual(
          {
            ...edited.artifact.slides[0],
            title: deck.artifact.slides[0].title,
          },
          deck.artifact.slides[0],
          "Title-only edit changed first-slide content",
        );
        const exp = await json(`/api/versions/${edited.version}/exports`, {});
        const ready = await poll(
          `/api/exports/${exp.id}`,
          (e) => e.status === "succeeded",
        );
        assert.equal(ready.version_id, edited.version);
        const { bytes } = await request(`/api/exports/${exp.id}/download`);
        const checked = await checkPptxPackage(
          bytes,
          edited.artifact.slides.length,
        );
        await writeFile(path.join(out, "edited-deck.pptx"), bytes, {
          mode: 0o600,
        });
        const reopened = await json(`/api/projects/${slides.id}`);
        assert.equal(reopened.current_version, edited.version);
        assert.deepEqual(reopened.artifact, edited.artifact);
        return {
          version: edited.version,
          parent: edited.parent,
          run: edited.run,
          export: exp.id,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          package: checked,
          warnings: ready.warnings,
          officeVisual: "not_run",
        };
      },
    );
    // Uses an entirely separate anonymous session; never changes the owner cookie.
    await step("Fresh-session project isolation", async () => {
      const stranger = await fetch(origin + "/api/session", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
      assert.equal(stranger.status, 200);
      const token = stranger.headers
        .get("set-cookie")
        ?.match(/atoms_session=([^;]+)/)?.[1];
      assert.ok(token);
      await stranger.body?.cancel();
      const denied = await fetch(origin + `/api/projects/${web.id}`, {
        headers: { Cookie: `atoms_session=${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
      assert.ok(
        [400, 403, 404].includes(denied.status),
        "second visitor could access owner project",
      );
      await denied.body?.cancel();
      return {
        status: denied.status,
        scope:
          "one private project API boundary, not independent public browser acceptance",
      };
    });
    report.status = "api_checks_passed_manual_acceptance_required";
    return { report, out };
  } catch (error) {
    report.status = "failed_or_incomplete";
    // Avoid storing third-party error bodies, request headers, cookies or credentials.
    report.error =
      error instanceof Error ? error.message : "Unknown verification failure";
    throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    await writeFile(
      path.join(out, "report.json"),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    console.log(
      `Private evidence: ${out}. Session token not persisted. Generated projects are not deleted.`,
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  verifyLive().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
