import { handleComposerKey } from "./composer-key.js";
import { requestApi as api } from "./api.js";
import { WorkspaceBoot, loadWorkspace } from "./workspace-boot.js";
import { nextResultTab, type ResultTab } from "./result-tabs.js";
import { RecentProjects } from "./recent-projects.js";
import { mergeExportJob, type ExportJob } from "./export-state.js";
import { retryDraft } from "./retry-draft.js";
import { activeRunId, projectSaveLabel } from "./run-state.js";
import {
  acceptanceReportFilename,
  buildAcceptanceReport,
} from "./acceptance-report.js";
import { WebPreview } from "./web-preview.js";
import { CodePanel } from "./code-panel.js";
import {
  ResearchDepthPicker,
  ResearchModeSwitch,
  ResearchPanel,
  type WorkspaceMode,
} from "./research-panel.js";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AttachmentFeedback } from "./attachment-feedback.js";
import {
  SlidesEditor,
  fieldLabel,
  type SlideSelectionContext,
} from "./slides-editor.js";
import { MAX_ATTACHMENTS_PER_RUN, MAX_PROMPT_CHARS } from "../limits.js";
import "./style.css";
type Kind = "web_app" | "slides";
const icon = (kind: Kind) => (kind === "slides" ? "▤" : "⌘");
const stage: Record<string, string> = {
  queued: "等待执行",
  waiting: "等待执行",
  preparing: "准备上下文",
  researching: "深度研究中",
  generating: "正在生成",
  validating: "正在检查",
  succeeded: "已保存新版本",
  failed: "任务失败",
  interrupted: "任务中断",
  conflicted: "版本冲突",
  running: "正在执行",
};
function App() {
  const [boot, setBoot] = useState<"loading" | "ready" | "failed">("loading"),
    [bootAttempt, setBootAttempt] = useState(0),
    [bootError, setBootError] = useState(""),
    [projects, setProjects] = useState<any[]>([]),
    [current, setCurrent] = useState<any>(null),
    [kind, setKind] = useState<Kind>("web_app"),
    [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("create"),
    [researchMaxSources, setResearchMaxSources] = useState(6),
    [prompt, setPrompt] = useState(""),
    [retryTarget, setRetryTarget] = useState<{
      projectId: string;
      runId: string;
    } | null>(null),
    [selected, setSelected] = useState<string[]>([]),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [slideDirty, setSlideDirty] = useState(false),
    [config, setConfig] = useState<any>(null),
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState<ResultTab>("preview"),
    [slide, setSlide] = useState(0),
    [slideSelection, setSlideSelection] =
      useState<SlideSelectionContext | null>(null),
    [history, setHistory] = useState(false),
    [sidebarExpanded, setSidebarExpanded] = useState(false),
    [exportJob, setExportJob] = useState<ExportJob | null>(null),
    [runtime, setRuntime] = useState(""),
    [mobile, setMobile] = useState(false),
    [events, setEvents] = useState<any[]>([]);
  const uploadRef = useRef<HTMLInputElement>(null),
    active = useRef<string | null>(null),
    pendingPptDownload = useRef<string | null>(null),
    selectedRef = useRef<string[]>([]),
    submission = useRef<{ signature: string; key: string } | null>(null);
  selectedRef.current = selected;
  const refreshList = async () => setProjects(await api("/projects"));
  const refresh = async (pid: string) => {
    const p = await api("/projects/" + pid);
    if (active.current === pid) {
      setCurrent(p);
      setExportJob((prev) => mergeExportJob(prev, p.exportJob));
    }
    await refreshList();
    return p;
  };
  useEffect(() => {
    let cancelled = false;
    setBoot("loading");
    setBootError("");
    void (async () => {
      try {
        const pid = new URLSearchParams(location.search).get("project");
        const snapshot = await loadWorkspace(api, pid);
        if (cancelled) return;
        active.current = pid;
        setConfig(snapshot.config);
        setProjects(snapshot.projects);
        setCurrent(snapshot.current);
        setExportJob(snapshot.current?.exportJob ?? null);
        setBoot("ready");
      } catch (e) {
        if (!cancelled) {
          setBootError((e as Error).message);
          setBoot("failed");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);
  useEffect(() => {
    if (!current) return;
    const running =
      current.run && ["queued", "running"].includes(current.run.status);
    const processing = current.attachments.some((a: any) =>
      ["uploaded", "processing"].includes(a.status),
    );
    if (!running && !processing) return;
    const pid = current.id;
    const timer = setInterval(
      () => void refresh(pid).catch((e) => setError(e.message)),
      1800,
    );
    return () => clearInterval(timer);
  }, [
    current?.id,
    current?.run?.status,
    current?.attachments?.map((a: any) => a.status).join(),
  ]);
  useEffect(() => {
    setEvents([]);
    const rid = current?.run?.id;
    if (!rid || !["queued", "running"].includes(current.run.status)) return;
    const pid = current.id;
    const es = new EventSource("/api/runs/" + rid + "/events");
    es.onmessage = (e) => {
      const item = JSON.parse(e.data);
      setEvents((prev) =>
        prev.some((x) => x.seq === item.seq) ? prev : [...prev, item],
      );
      if (
        ["succeeded", "failed", "interrupted", "conflicted"].includes(
          String(item.type),
        )
      ) {
        es.close();
        void refresh(pid).catch((failure) => setError(failure.message));
      }
    };
    return () => es.close();
  }, [current?.run?.id]);
  useEffect(() => {
    if (!exportJob || !["queued", "running"].includes(exportJob.status)) return;
    const pid = active.current;
    let cancelled = false;
    const timer = setInterval(
      () =>
        void api("/exports/" + exportJob.id)
          .then((job) => {
            if (!cancelled && active.current === pid)
              setExportJob((prev) => mergeExportJob(prev, job));
          })
          .catch((e) => {
            if (!cancelled && active.current === pid) setError(e.message);
          }),
      1000,
    );
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [exportJob?.id, exportJob?.status]);
  useEffect(() => {
    if (
      exportJob?.status !== "succeeded" ||
      pendingPptDownload.current !== exportJob.id
    )
      return;
    pendingPptDownload.current = null;
    downloadPptx(exportJob);
    setNotice("PPTX 已生成并开始下载；若浏览器拦截，请再次点击“导出 PPTX”。");
  }, [exportJob?.id, exportJob?.status]);
  useEffect(() => {
    const count =
      current?.artifact?.kind === "slides" ? current.artifact.slides.length : 0;
    setSlide((index) => Math.max(0, Math.min(index, Math.max(0, count - 1))));
    setSlideSelection(null);
  }, [current?.current_version]);
  useEffect(() => {
    if (!slideSelection) return;
    const frame = requestAnimationFrame(() => {
      document
        .querySelector<HTMLTextAreaElement>(
          '.composer textarea[aria-label="需求描述"]',
        )
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    slideSelection?.target.slideId,
    slideSelection?.target.field,
    slideSelection?.quote,
  ]);
  const resetWorkspace = () => {
    if (
      slideDirty &&
      !confirm("当前有未保存的幻灯片草稿（已暂存在此浏览器），仍要离开？")
    )
      return;
    active.current = null;
    setCurrent(null);
    setSelected([]);
    selectedRef.current = [];
    setPrompt("");
    setError("");
    setNotice("");
    pendingPptDownload.current = null;
    setExportJob(null);
    setHistory(false);
    setEvents([]);
    setRuntime("");
    setSlide(0);
    setSlideSelection(null);
    setTab("preview");
    setWorkspaceMode("create");
    setResearchMaxSources(6);
    setRetryTarget(null);
    historyUrl(null);
  };
  const open = async (p: any) => {
    if (busy) return;
    if (
      slideDirty &&
      !confirm("当前有未保存的幻灯片草稿（已暂存在此浏览器），仍要切换项目？")
    )
      return;
    setBusy(true);
    setCurrent(null);
    setRetryTarget(null);
    setWorkspaceMode("create");
    setResearchMaxSources(6);
    setError("");
    setNotice("");
    pendingPptDownload.current = null;
    setPrompt("");
    setSelected([]);
    setTab("preview");
    setSlide(0);
    setSlideSelection(null);
    setExportJob(null);
    setRuntime("");
    setHistory(false);
    active.current = p.id;
    historyUrl(p.id);
    try {
      await refresh(p.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ensureProject = async () => {
    if (current) return current;
    const p = await api("/projects", "POST", {
      kind,
      title: kind === "slides" ? "新的演示文稿" : "新的网页 / 游戏",
    });
    active.current = p.id;
    historyUrl(p.id);
    return refresh(p.id);
  };
  const send = async () => {
    if (!prompt.trim() || busy) return;
    if (slideDirty) {
      setError("请先保存或放弃幻灯片草稿，再让 AI 修改。");
      return;
    }
    const sentPrompt = prompt;
    const sentAttachments = [...selected];
    const sentMode = workspaceMode;
    const sentResearchMaxSources = researchMaxSources;
    const sentRetry = retryTarget;
    const sentSlideTargets =
      current?.kind === "slides" && slideSelection
        ? [
            {
              target: slideSelection.target,
              quote: slideSelection.quote,
            },
          ]
        : [];
    setBusy(true);
    setError("");
    try {
      const p = await ensureProject();
      const input = {
        prompt: sentPrompt.trim(),
        attachments: sentAttachments,
        baseRevision: p.revision,
        ...(sentRetry && sentRetry.projectId === p.id
          ? { retryOf: sentRetry.runId }
          : {}),
        ...(p.kind === "slides" && sentSlideTargets.length
          ? { slideTargets: sentSlideTargets }
          : {}),
        mode: sentMode,
        ...(sentMode === "deep_research"
          ? {
              research: {
                enabled: true,
                maxSources: sentResearchMaxSources,
              },
            }
          : {}),
      };
      const signature = JSON.stringify({ projectId: p.id, ...input });
      if (submission.current?.signature !== signature)
        submission.current = { signature, key: crypto.randomUUID() };
      await api("/projects/" + p.id + "/runs", "POST", {
        ...input,
        idempotencyKey: submission.current!.key,
      });
      // A later draft typed while submission is pending belongs to the user.
      setPrompt((draft) => (draft === sentPrompt ? "" : draft));
      setRetryTarget((target) => (target === sentRetry ? null : target));
      setSlideSelection(null);
      await refresh(p.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const retryAttachment = async (aid: string) => {
    if (busy) return;
    const pid = active.current;
    if (!pid) return;
    setBusy(true);
    setError("");
    try {
      await api("/attachments/" + aid + "/retry", "POST", {});
      await refresh(pid);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (files.length + selectedRef.current.length > MAX_ATTACHMENTS_PER_RUN)
        throw Error(`每次最多关联${MAX_ATTACHMENTS_PER_RUN}个附件，请减少选择`);
      const p = await ensureProject();
      let chosen = [...selectedRef.current];
      for (const f of Array.from(files)) {
        if (selectedRef.current.length >= MAX_ATTACHMENTS_PER_RUN)
          throw Error(`每次最多关联${MAX_ATTACHMENTS_PER_RUN}个附件`);
        const form = new FormData();
        form.append("file", f);
        const r = await fetch("/api/projects/" + p.id + "/attachments", {
            method: "POST",
            body: form,
          }),
          out = await r.json();
        if (!r.ok) throw Error(out.error);
        chosen = [...chosen, out.id];
        selectedRef.current = chosen;
        setSelected(chosen);
      }
      await refresh(p.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };
  const exportPpt = async () => {
    if (slideDirty) {
      setError("请先保存幻灯片草稿，再导出最新内容。");
      return;
    }
    setError("");
    setNotice("");
    const pid = current.id;
    try {
      const job = await api(
        "/versions/" + current.current_version + "/exports",
        "POST",
        {},
      );
      if (active.current === pid) {
        setExportJob((prev) => mergeExportJob(prev, job));
        if (job.status === "succeeded") {
          downloadPptx(job);
          setNotice(
            "PPTX 已生成并开始下载；若浏览器拦截，请再次点击“导出 PPTX”。",
          );
        } else {
          pendingPptDownload.current = job.id;
          setNotice("正在生成可编辑 PPTX，完成后会自动下载。");
        }
      }
    } catch (e) {
      if (active.current === pid) setError((e as Error).message);
    }
  };
  const restore = async (v: any) => {
    if (slideDirty) {
      setError("请先保存或放弃草稿，再恢复历史版本。");
      return;
    }
    if (!confirm("恢复此代码/内容版本？业务数据不会回滚。")) return;
    try {
      await api("/projects/" + current.id + "/restore", "POST", {
        versionId: v.id,
        revision: current.revision,
      });
      await refresh(current.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const downloadAcceptance = () => {
    const report = buildAcceptanceReport(current);
    const url = URL.createObjectURL(
      new Blob([report.markdown], { type: "text/markdown;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = acceptanceReportFilename(current);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      `验收报告已下载：${report.decision}。通过 ${report.passed} 项，失败 ${report.failed} 项，未执行 ${report.notRun} 项。`,
    );
  };
  const changeTab = (next: ResultTab) => {
    if (slideDirty && next !== "preview") {
      setError("请先保存或放弃幻灯片草稿，再切换结果视图。");
      return false;
    }
    setTab(next);
    return true;
  };
  const running = activeRunId(current);
  const attachments = current?.attachments || [];
  const unready = selected.some(
    (s) => attachments.find((a: any) => a.id === s)?.status !== "ready",
  );
  const ready = !!current?.artifact;
  if (boot !== "ready")
    return (
      <WorkspaceBoot
        error={boot === "failed" ? bootError || "连接失败" : undefined}
        onRetry={() => setBootAttempt((value) => value + 1)}
      />
    );
  return (
    <div
      className={
        "app " +
        (current ? "is-workspace " : "is-home ") +
        (sidebarExpanded ? "sidebar-expanded" : "sidebar-collapsed")
      }
    >
      <aside className="sidebar" aria-label="项目导航">
        <button
          className="brand"
          aria-label="返回首页"
          title="返回首页"
          disabled={busy}
          onClick={resetWorkspace}
        >
          <span className="brand-mark">f</span>
          <span className="brand-name">forma</span>
          <span className="beta">BETA</span>
        </button>
        <button
          className="new-project"
          aria-label="新建作品"
          title="新建作品"
          disabled={busy}
          onClick={resetWorkspace}
        >
          ＋ 新建作品 <span>↗</span>
        </button>
        <div className="side-label">你的工作空间</div>
        <div className="project-list">
          {projects.length === 0 ? (
            <p className="muted empty-projects">
              还没有作品。
              <br />
              从一个想法开始吧。
            </p>
          ) : (
            projects.map((p) => (
              <button
                key={p.id}
                title={p.title}
                aria-label={p.title}
                aria-current={current?.id === p.id ? "page" : undefined}
                disabled={busy}
                className={
                  "project-item " + (current?.id === p.id ? "active" : "")
                }
                onClick={() => void open(p)}
              >
                <span>{icon(p.kind)}</span>
                <div>
                  {p.title}
                  <small>
                    {p.kind === "slides" ? "演示文稿" : "网页 / 游戏"}
                    {p.active_run ? " · 执行中" : ""}
                  </small>
                </div>
              </button>
            ))
          )}
        </div>
        <div className="workspace-note">
          <span className="dot" /> 匿名私有工作空间
          <p>
            项目绑定当前浏览器的访客身份，有效期 30 天。身份到期或清除 Cookie
            后无法找回。
          </p>
        </div>
        <div className="profile">
          <span className="avatar">访</span>
          <div>
            访客工作空间<small>无需注册 · 开始创造</small>
          </div>
        </div>
      </aside>
      <main className={current ? "workspace" : "home"}>
        <header className="app-header">
          <div className="project-heading">
            {current && (
              <button
                className="sidebar-toggle"
                aria-label={sidebarExpanded ? "收起项目导航" : "展开项目导航"}
                aria-expanded={sidebarExpanded}
                onClick={() => setSidebarExpanded((value) => !value)}
              >
                ☰
              </button>
            )}
            <div className="breadcrumbs" title={current?.title}>
              {current ? current.title : "工作空间"}
            </div>
          </div>
          <div className="top-actions">
            <span
              className={"model-status " + (config?.modelReady ? "on" : "")}
            >
              {config?.modelReady ? "模型已配置" : "模型待配置"}
            </span>
            {current && (
              <span className="save-status">
                {projectSaveLabel(current, running)}
              </span>
            )}
            {ready && (
              <button onClick={() => setHistory(!history)}>
                ◷ 版本 {current.versions.length}
              </button>
            )}
            {current?.kind === "slides" && ready && (
              <button
                className="accent-button"
                onClick={() => void exportPpt()}
              >
                ↓ 导出 PPTX
              </button>
            )}
          </div>
        </header>
        {!current ? (
          <section className="hero">
            <div className="eyebrow">
              <span /> 从想法到可用的作品
            </div>
            <h1>
              {workspaceMode === "deep_research"
                ? "把一个复杂问题研究透彻。"
                : "描述你的想法，开始构建。"}
            </h1>
            <p className="hero-sub">
              {workspaceMode === "deep_research"
                ? "先检索来源、核验证据，再生成演示、网页或游戏。"
                : "创建交互应用，或把资料变成下一场演示。"}
            </p>
            <Composer
              {...{
                prompt,
                setPrompt,
                send,
                busy,
                running,
                unready,
                uploadRef,
                upload,
                retryAttachment,
                kind,
                selected,
                attachments,
                setSelected,
                workspaceMode,
                setWorkspaceMode,
                researchMaxSources,
                setResearchMaxSources,
                slideSelection,
                clearSlideSelection: () => setSlideSelection(null),
              }}
            />
            <div className="kind-switch">
              <button
                aria-pressed={kind === "web_app"}
                className={kind === "web_app" ? "selected" : ""}
                onClick={() => setKind("web_app")}
              >
                ⌘ 网页 / 游戏
              </button>
              <button
                aria-pressed={kind === "slides"}
                className={kind === "slides" ? "selected" : ""}
                onClick={() => setKind("slides")}
              >
                ▤ 演示文稿
              </button>
            </div>
            <div className="examples">
              {(workspaceMode === "deep_research"
                ? [
                    [
                      "⊕",
                      "技术趋势研究",
                      "研究生成式 AI 编程工具的最新进展、主要玩家和关键差异，并做成一份汇报。",
                    ],
                    [
                      "◎",
                      "竞品与市场分析",
                      "深入比较三个协作产品的定位、核心功能和用户反馈，整理成有来源的报告。",
                    ],
                    [
                      "✳",
                      "论文综述",
                      "检索某个研究方向的重要论文和近期进展，梳理方法、证据与争议，并生成 PPT。",
                    ],
                  ]
                : kind === "web_app"
                  ? [
                      [
                        "◷",
                        "专注任务板",
                        "制作一个可新增、完成和筛选任务的精致任务板，数据刷新后保留。",
                      ],
                      [
                        "↗",
                        "个人作品集",
                        "制作一个适合设计师的交互作品集，带分类筛选和项目详情。",
                      ],
                      [
                        "◈",
                        "预算计算器",
                        "制作一个旅行预算计算器，可以增删开销并按类别汇总。",
                      ],
                    ]
                  : [
                      [
                        "▤",
                        "产品发布会",
                        "生成6页产品发布演示文稿：用户痛点、产品方案、核心价值、功能亮点、使用场景和下一步。",
                      ],
                      [
                        "◎",
                        "项目汇报",
                        "生成6页项目进展汇报，内容简洁、层级清晰、深色商务主题。",
                      ],
                      [
                        "✳",
                        "从资料开始",
                        "根据我上传的资料，整理一份面向非技术受众的5页演示文稿。",
                      ],
                    ]
              ).map(([i, t, p]) => (
                <button key={t} onClick={() => setPrompt(p)}>
                  <span>{i}</span>
                  {t}
                  <b>↗</b>
                </button>
              ))}
            </div>
            <p className="home-foot">真实生成 · 持续修改 · 保存每一次进展</p>
            <RecentProjects
              projects={projects}
              busy={busy}
              onOpen={(p) => void open(p)}
            />
          </section>
        ) : (
          <div className="editor">
            <section className="chat">
              <div className="chat-heading">
                <span className="mini-mark">f</span>
                <div>
                  一起把它做好
                  <small>
                    {current.kind === "slides"
                      ? "演示文稿 · 可编辑 PPTX 导出"
                      : "网页 / 游戏 · 浏览器端交互应用"}
                  </small>
                </div>
              </div>
              <div className="messages">
                {current.messages.length === 0 ? (
                  <div className="chat-empty">
                    <span>✳</span>
                    <h3>作品从这里开始</h3>
                    <p>描述目标、功能与风格，或先上传参考资料。</p>
                  </div>
                ) : (
                  current.messages.map((m: any) => (
                    <article className={"message " + m.role} key={m.id}>
                      <label>{m.role === "user" ? "你" : "Forma"}</label>
                      <div>{m.content}</div>
                      {m.context?.slideTargets?.map(
                        (selection: any, index: number) => {
                          const page = current.artifact?.slides?.findIndex(
                            (item: any) => item.id === selection.target.slideId,
                          );
                          return (
                            <small
                              className="message-context"
                              key={`${selection.target.slideId}:${selection.target.field}:${index}`}
                            >
                              ✦ 第 {page >= 0 ? page + 1 : "?"} 页 ·{" "}
                              {fieldLabel(selection.target.field)}
                              {selection.quote
                                ? ` · “${String(selection.quote).slice(0, 80)}”`
                                : ""}
                            </small>
                          );
                        },
                      )}
                      {m.attachment_ids?.length > 0 && (
                        <small>▧ 附带 {m.attachment_ids.length} 个文件</small>
                      )}
                    </article>
                  ))
                )}
                {current.run && (
                  <div className={"run-card " + current.run.status}>
                    <div>
                      <span className={running ? "spinner" : ""}>
                        {running ? "" : "◉"}
                      </span>
                      <b>{stage[current.run.status] || current.run.status}</b>
                    </div>
                    {running && (
                      <p>{stage[current.run.stage] || current.run.stage}</p>
                    )}
                    {events
                      .filter((e) => e.payload.message !== current.run.error)
                      .slice(-3)
                      .map((e) => (
                        <small key={e.seq}>{e.payload.message}</small>
                      ))}
                    {current.run.error && (
                      <>
                        <p>{current.run.error}</p>
                        <button
                          disabled={busy || !!running}
                          onClick={() => {
                            if (current.run.input?.commentIds?.length) {
                              setError(
                                "这是旧版评论任务，无法从当前界面恢复评论选择。请在“选择给 AI”中重新定位页面内容后提交。",
                              );
                              return;
                            }
                            const draft = retryDraft(
                              current.run,
                              current.messages,
                            );
                            setPrompt(draft.prompt);
                            setSelected(draft.attachments);
                            selectedRef.current = draft.attachments;
                            setWorkspaceMode(
                              draft.mode === "deep_research" ||
                                draft.research?.enabled
                                ? "deep_research"
                                : "create",
                            );
                            setResearchMaxSources(
                              draft.research?.maxSources || 6,
                            );
                            const restoredTarget = draft.slideTargets?.[0];
                            const restoredIndex = restoredTarget
                              ? current.artifact.slides.findIndex(
                                  (item: any) =>
                                    item.id === restoredTarget.target.slideId,
                                )
                              : -1;
                            if (restoredTarget && restoredIndex >= 0) {
                              setSlide(restoredIndex);
                              setSlideSelection({
                                target: restoredTarget.target as any,
                                quote: restoredTarget.quote || "",
                                page: restoredIndex,
                                label: fieldLabel(restoredTarget.target.field),
                                slideTitle:
                                  current.artifact.slides[restoredIndex].title,
                              });
                            } else {
                              setSlideSelection(null);
                            }
                            setRetryTarget({
                              projectId: current.id,
                              runId: draft.retryOf,
                            });
                          }}
                        >
                          恢复需求以重试
                        </button>
                        {retryTarget?.runId === current.run.id && (
                          <small>
                            已恢复附件和主题；发送时基于当前版本重试，不会自动调用模型。
                          </small>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
              <Composer
                {...{
                  prompt,
                  setPrompt,
                  send,
                  busy,
                  running,
                  unready,
                  uploadRef,
                  upload,
                  retryAttachment,
                  kind: current.kind,
                  selected,
                  attachments,
                  setSelected,
                  workspaceMode,
                  setWorkspaceMode,
                  researchMaxSources,
                  setResearchMaxSources,
                  slideSelection,
                  clearSlideSelection: () => setSlideSelection(null),
                }}
              />
            </section>
            <section className="result">
              <div className="result-toolbar">
                <div
                  className="tabs"
                  role="tablist"
                  aria-label="结果视图"
                  onKeyDown={(event) => {
                    const next = nextResultTab(tab, event.key);
                    if (!next) return;
                    event.preventDefault();
                    if (!changeTab(next)) return;
                    document.getElementById("tab-" + next)?.focus();
                  }}
                >
                  <button
                    role="tab"
                    aria-selected={tab === "preview"}
                    tabIndex={tab === "preview" ? 0 : -1}
                    aria-controls="result-panel"
                    id="tab-preview"
                    className={tab === "preview" ? "selected" : ""}
                    onClick={() => setTab("preview")}
                  >
                    {current.kind === "slides" ? "▤ 演示预览" : "◉ 实时预览"}
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === "research"}
                    tabIndex={tab === "research" ? 0 : -1}
                    aria-controls="result-panel"
                    id="tab-research"
                    className={tab === "research" ? "selected" : ""}
                    onClick={() => changeTab("research")}
                  >
                    ⊕ 研究来源
                    {current.research?.sources?.length
                      ? ` ${current.research.sources.length}`
                      : ""}
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === "code"}
                    tabIndex={tab === "code" ? 0 : -1}
                    aria-controls="result-panel"
                    id="tab-code"
                    className={tab === "code" ? "selected" : ""}
                    onClick={() => changeTab("code")}
                  >
                    {current.kind === "slides" ? "内容数据" : "〈/〉代码"}
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === "checks"}
                    tabIndex={tab === "checks" ? 0 : -1}
                    aria-controls="result-panel"
                    id="tab-checks"
                    className={tab === "checks" ? "selected" : ""}
                    onClick={() => changeTab("checks")}
                  >
                    检查记录
                  </button>
                </div>
                {ready && current.kind === "web_app" && (
                  <button onClick={() => setMobile(!mobile)}>
                    {mobile ? "▱ 桌面" : "▯ 移动"}
                  </button>
                )}
              </div>
              <div
                id="result-panel"
                className="result-panel"
                role="tabpanel"
                aria-labelledby={"tab-" + tab}
              >
                {!ready ? (
                  <div className="result-empty">
                    <div className="empty-shape">
                      {current.kind === "slides" ? "▤" : "⌘"}
                    </div>
                    <h2>这里，即将呈现你的想法</h2>
                    <p>
                      {running
                        ? "正在构建，进展会显示在左侧。"
                        : "发送需求后，在这里查看并体验结果。"}
                    </p>
                  </div>
                ) : tab === "research" ? (
                  <ResearchPanel research={current.research} />
                ) : tab === "code" ? (
                  current.kind === "slides" ? (
                    <pre className="code">
                      {JSON.stringify(current.artifact, null, 2)}
                    </pre>
                  ) : (
                    <CodePanel
                      key={current.id + ":" + current.current_version}
                      project={current}
                      onError={setError}
                      onRefresh={async () => {
                        const updated = await refresh(current.id);
                        setError("");
                        return updated;
                      }}
                    />
                  )
                ) : tab === "checks" ? (
                  <div className="checks">
                    <div className="checks-heading">
                      <div>
                        <h2>当前版本检查记录</h2>
                        <p>仅显示实际执行的检查，不代表全部功能已验证。</p>
                      </div>
                      <button onClick={downloadAcceptance}>
                        ↓ 导出交付验收报告
                      </button>
                    </div>
                    <p className="checks-description">
                      报告会汇总当前版本的检查状态、浏览器截图、研究来源和 PPTX
                      交付证据，便于归档和复核。
                    </p>
                    {current.checks.map((c: any) => (
                      <div key={c.scope}>
                        <span>{c.status === "passed" ? "✓" : "○"}</span>
                        <section>
                          <b>{c.scope}</b>
                          <p>{c.detail}</p>
                          {c.versionId && c.time && (
                            <small>
                              版本 {c.versionId.slice(0, 8)} · 记录于{" "}
                              {new Date(c.time).toLocaleString()}
                            </small>
                          )}
                        </section>
                        <small>
                          {c.status === "passed"
                            ? "通过"
                            : c.status === "failed"
                              ? "失败"
                              : "未执行"}
                        </small>
                      </div>
                    ))}
                    {current.artifact?.qaImageUrls?.length > 0 && (
                      <div className="check-evidence">
                        <h3>浏览器验收截图</h3>
                        <p>
                          截图来自保存版本时的真实 Chromium
                          运行，不代表设计质量已经独立评审。
                        </p>
                        <div>
                          {current.artifact.qaImageUrls.map(
                            (url: string, index: number) => (
                              <a
                                key={url}
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <img
                                  src={url}
                                  alt={
                                    index === 0
                                      ? "桌面浏览器验收截图"
                                      : "移动端浏览器验收截图"
                                  }
                                />
                              </a>
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : current.kind === "slides" ? (
                  <SlidesEditor
                    key={current.id + ":" + current.current_version}
                    project={{ ...current, modelReady: config.modelReady }}
                    index={slide}
                    onIndexChange={setSlide}
                    blocked={!!running || busy}
                    onDirty={setSlideDirty}
                    onSelectionChange={setSlideSelection}
                    selection={slideSelection}
                    onRefresh={async () => {
                      const updated = await refresh(current.id);
                      setError("");
                      return updated;
                    }}
                  />
                ) : (
                  <div className={"preview-wrap " + (mobile ? "mobile" : "")}>
                    <WebPreview
                      key={current.id + ":" + current.current_version}
                      artifact={current.artifact}
                      pid={current.id}
                      version={current.current_version}
                      onError={setRuntime}
                    />
                    <p className="preview-note">隔离运行 · 数据仅限本项目</p>
                  </div>
                )}
                {runtime && (
                  <div className="runtime-error">
                    运行提示：{runtime}
                    <button onClick={() => setRuntime("")}>×</button>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
        {error && (
          <div className="toast" role="alert">
            <span>!</span>
            {error}
            <button onClick={() => setError("")}>×</button>
          </div>
        )}
        {notice && (
          <div className="toast success" role="status">
            <span>✓</span>
            {notice}
            <button onClick={() => setNotice("")}>×</button>
          </div>
        )}
        {history && current && (
          <div className="history-panel">
            <h3>
              版本历史<button onClick={() => setHistory(false)}>×</button>
            </h3>
            <p>恢复内容不会回滚应用业务数据。</p>
            {current.versions.map((v: any, i: number) => (
              <article key={v.id}>
                <b>{v.title}</b>
                <small>{new Date(v.created_at).toLocaleString()}</small>
                <button
                  disabled={!!running || current.current_version === v.id}
                  onClick={() => void restore(v)}
                >
                  {current.current_version === v.id ? "当前版本" : "恢复此版本"}
                </button>
              </article>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
function historyUrl(pid: string | null) {
  window.history.replaceState(null, "", pid ? "?project=" + pid : "/");
}
function downloadPptx(job: ExportJob) {
  const link = document.createElement("a");
  link.href = "/api/exports/" + job.id + "/download";
  link.download = `presentation-${job.version_id.slice(0, 8)}.pptx`;
  document.body.append(link);
  link.click();
  link.remove();
}
function Composer({
  prompt,
  setPrompt,
  send,
  busy,
  running,
  unready,
  uploadRef,
  upload,
  retryAttachment,
  kind,
  selected,
  attachments,
  setSelected,
  workspaceMode,
  setWorkspaceMode,
  researchMaxSources,
  setResearchMaxSources,
  slideSelection,
  clearSlideSelection,
}: any) {
  return (
    <div
      className={
        "composer" +
        (workspaceMode === "deep_research" ? " is-research-mode" : "")
      }
    >
      <div className="workspace-mode-row">
        <ResearchModeSwitch
          mode={workspaceMode}
          disabled={busy || !!running}
          onChange={setWorkspaceMode}
        />
        {workspaceMode === "deep_research" && (
          <ResearchDepthPicker
            value={researchMaxSources}
            disabled={busy || !!running}
            onChange={setResearchMaxSources}
          />
        )}
        <small>
          {workspaceMode === "deep_research"
            ? "先研究再创作 · 来源会保存到项目中"
            : "直接开始制作"}
        </small>
      </div>
      {slideSelection && (
        <div className="ai-selection-chip" role="status">
          <span aria-hidden="true">✦</span>
          <div>
            <small>AI 批注 · 已选中 PPT 内容</small>
            <b>
              第 {slideSelection.page + 1} 页 · {slideSelection.label}
            </b>
            {slideSelection.quote && (
              <q>{slideSelection.quote.slice(0, 160)}</q>
            )}
          </div>
          <button
            type="button"
            aria-label="移除 AI 修改位置"
            onClick={clearSlideSelection}
          >
            ×
          </button>
        </div>
      )}
      <textarea
        aria-label="需求描述"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          handleComposerKey(
            e,
            Boolean(prompt.trim()) && !busy && !running && !unready,
            send,
          );
        }}
        placeholder={
          slideSelection
            ? slideSelection.target.field.startsWith("picture.")
              ? "描述图片操作，例如：只保留图表、放大一点、缩小一点…"
              : "在左侧描述要怎样修改选中的 PPT 内容…"
            : workspaceMode === "deep_research"
              ? "输入要深入研究的问题，以及最终想做成的作品…"
              : kind === "slides"
                ? "这次，你想向谁讲述什么？"
                : "描述你的想法，例如一个能保存数据的任务板…"
        }
        maxLength={MAX_PROMPT_CHARS}
      />
      {selected.length > 0 && (
        <div className="attachment-chips">
          {selected.map((s: string) => {
            const a = attachments.find((x: any) => x.id === s);
            return (
              <span
                key={s}
                title={a?.error || a?.normalized?.warnings?.join("；")}
              >
                ▧ {a?.name || "上传中"}{" "}
                <small>
                  {a?.status === "ready"
                    ? "✓"
                    : a?.status === "failed"
                      ? "失败"
                      : "处理中"}
                </small>
                <button
                  aria-label={`取消选择附件 ${a?.name || "上传中"}`}
                  onClick={() =>
                    setSelected((prev: string[]) => prev.filter((x) => x !== s))
                  }
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="attachment-library">
          {attachments
            .filter((a: any) => !selected.includes(a.id))
            .map((a: any) => (
              <button
                key={a.id}
                title={a.error || a.normalized?.warnings?.join("；") || a.name}
                disabled={
                  a.status !== "ready" ||
                  selected.length >= MAX_ATTACHMENTS_PER_RUN ||
                  busy ||
                  running
                }
                onClick={() => setSelected((prev: string[]) => [...prev, a.id])}
              >
                ＋ {a.name}{" "}
                {a.status === "failed"
                  ? "（失败）"
                  : a.status !== "ready"
                    ? "（处理中）"
                    : ""}
              </button>
            ))}
        </div>
      )}
      <AttachmentFeedback
        attachments={attachments}
        disabled={busy || !!running}
        onRetry={retryAttachment}
      />
      <div className="composer-tools">
        <input
          ref={uploadRef}
          hidden
          type="file"
          multiple
          accept=".png,.jpg,.jpeg,.webp,.txt,.md,.pdf,.docx,.pptx"
          onChange={(e) => void upload(e.target.files)}
        />
        <button
          className="attach"
          disabled={busy}
          onClick={() => uploadRef.current?.click()}
        >
          ＋ <span>附件</span>
        </button>
        <small>
          {running ? "当前任务执行中" : "Enter 发送 · Shift + Enter 换行"}
        </small>
        <button
          className="send"
          aria-label="发送需求"
          disabled={!prompt.trim() || busy || !!running || unready}
          onClick={() => void send()}
        >
          {busy ? "…" : "↑"}
        </button>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
