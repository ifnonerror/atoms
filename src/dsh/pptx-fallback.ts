import { execFile } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ResearchResult } from "../research.js";

const run = promisify(execFile);

type FallbackWorkspace = {
  directory: string;
};

type SourceAsset = {
  alias: string;
  file: string;
};

type SourceManifest = {
  pdfAssets?: SourceAsset[];
  inputs?: {
    name: string;
    path: string;
    mime: string;
  }[];
};

type PlanSlide = {
  layout: "cover" | "content";
  title: string;
  subtitle?: string[];
  body?: string[];
  image?: string;
  notes?: string;
};

function pythonCommand() {
  return process.platform === "win32" ? "python.exe" : "python3";
}

async function exists(file: string) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function runPython(directory: string, args: string[]) {
  return run(pythonCommand(), args, {
    cwd: directory,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
    },
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
}

function cleanLine(value: string) {
  return value
    .replace(/\u0000/g, "")
    .replace(/^\s*[-•●]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sourceSentences(text: string) {
  const withoutReferences = text.split(/\n\s*(?:references|参考文献)\s*\n/i)[0];
  const lines = withoutReferences
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(
      (line) =>
        line.length >= 24 &&
        line.length <= 360 &&
        !/^(?:arxiv:|https?:\/\/|\d{1,3}$)/i.test(line) &&
        !/^(?:figure|table|图|表)\s*\d+/i.test(line),
    );
  const sentences = lines.flatMap((line) =>
    line
      .split(/(?<=[.!?。！？])\s+/u)
      .map(cleanLine)
      .filter((part) => part.length >= 24),
  );
  return [...new Set(sentences)].slice(0, 240);
}

function shorten(value: string, limit = 150) {
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  const boundary = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("，"));
  return `${cut.slice(0, boundary > limit * 0.6 ? boundary : limit).trim()}…`;
}

function fallbackPlan(
  prompt: string,
  sourceText: string,
  assets: SourceAsset[],
  inputName: string,
): { title: string; slides: PlanSlide[] } {
  const chinese = /[\u3400-\u9fff]/u.test(prompt);
  const lines = sourceText
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(
      (line) =>
        line.length >= 8 &&
        line.length <= 140 &&
        !/^(?:abstract|introduction|references)$/i.test(line),
    );
  const documentTitle =
    lines.find((line) => /[\p{L}\p{Script=Han}]/u.test(line)) ||
    inputName
      .replace(/\.pdf$/i, "")
      .replace(/[-_]+/g, " ")
      .trim();
  const title = shorten(documentTitle, 90);
  const sentences = sourceSentences(sourceText);
  const used = new Set<string>();
  const groups = chinese
    ? [
        {
          title: "研究背景与核心问题",
          pattern:
            /background|problem|question|introduction|study|研究|背景|问题|挑战/i,
        },
        {
          title: "方法框架",
          pattern:
            /method|approach|agent|rewrite|analysis|updater|方法|智能体|改写|闭环/i,
        },
        {
          title: "主要实验结果",
          pattern:
            /result|outperform|improve|match|benchmark|loss|fid|结果|提升|优于|损失/i,
        },
        {
          title: "训练动态分析",
          pattern:
            /schedule|learning rate|momentum|precision|optimizer|学习率|动量|精度|优化器/i,
        },
        {
          title: "鲁棒性与异常处理",
          pattern:
            /robust|corrupt|spike|overfit|noise|鲁棒|损坏|尖峰|过拟合|异常/i,
        },
        {
          title: "成本、边界与局限",
          pattern:
            /cost|compute|time|limitation|practical|开销|成本|局限|边界|时间/i,
        },
        {
          title: "结论与启示",
          pattern: /conclusion|future|expect|suggest|总结|结论|展望|启示|未来/i,
        },
      ]
    : [
        {
          title: "Background and research questions",
          pattern: /background|problem|question|introduction|study|challenge/i,
        },
        {
          title: "Method",
          pattern: /method|approach|agent|rewrite|analysis|updater|loop/i,
        },
        {
          title: "Experimental results",
          pattern: /result|outperform|improve|match|benchmark|loss|fid/i,
        },
        {
          title: "Training dynamics",
          pattern: /schedule|learning rate|momentum|precision|optimizer/i,
        },
        {
          title: "Robustness",
          pattern: /robust|corrupt|spike|overfit|noise|failure/i,
        },
        {
          title: "Cost and limitations",
          pattern: /cost|compute|time|limitation|practical|trade-off/i,
        },
        {
          title: "Conclusions",
          pattern: /conclusion|future|expect|suggest|takeaway/i,
        },
      ];
  const slides: PlanSlide[] = [
    {
      layout: "cover",
      title,
      subtitle: [
        prompt,
        chinese
          ? "内容依据论文 PDF 原文，图表使用原始图像资源。"
          : "Grounded in the source PDF, with original figures preserved.",
      ],
    },
  ];
  const slideCount = Math.max(groups.length, Math.min(8, assets.length));
  for (let index = 0; index < slideCount; index++) {
    const group = groups[index % groups.length];
    let picked = sentences.filter(
      (sentence) => !used.has(sentence) && group.pattern.test(sentence),
    );
    if (picked.length < 3) {
      const unclaimed = sentences.filter((sentence) => !used.has(sentence));
      for (
        let offset = 0;
        offset < unclaimed.length && picked.length < 3;
        offset++
      ) {
        const candidate = unclaimed[(index * 3 + offset) % unclaimed.length];
        if (!picked.includes(candidate)) picked.push(candidate);
      }
    }
    picked = picked.slice(0, 3).map((sentence) => shorten(sentence));
    picked.forEach((sentence) => used.add(sentence));
    if (!picked.length) {
      picked = [
        chinese
          ? "宿主未从 PDF 中提取到足够的正文；请查看原始论文核对本页。"
          : "The host did not extract enough prose from the PDF; consult the source paper.",
      ];
    }
    slides.push({
      layout: "content",
      title: group.title,
      body: picked,
      ...(assets[index] ? { image: assets[index].alias } : {}),
      notes: chinese
        ? "由宿主确定性备用流程从论文 PDF 原文生成。"
        : "Generated by the host fallback from the source PDF.",
    });
  }
  return { title, slides: slides.slice(0, 30) };
}

function researchFallbackPlan(
  prompt: string,
  research: ResearchResult,
): { title: string; slides: PlanSlide[] } {
  const chinese = /[\u3400-\u9fff]/u.test(prompt);
  const evidence = research.sources.flatMap((source) =>
    source.evidence.map((item) => ({
      source,
      text: shorten(item, 180),
    })),
  );
  const first = evidence.slice(0, 5);
  const second = evidence.slice(5, 10);
  return {
    title: shorten(
      chinese
        ? `研究报告：${research.question}`
        : `Research: ${research.question}`,
      100,
    ),
    slides: [
      {
        layout: "cover",
        title: shorten(research.question, 100),
        subtitle: [
          chinese
            ? `深度研究备用成果 · ${research.sources.length} 个来源`
            : `Deep research fallback · ${research.sources.length} sources`,
          chinese
            ? "当前版本仅整理已抓取证据；模型未提交完整产物，请复核来源。"
            : "This recovery version preserves retrieved evidence because the model did not submit an artifact.",
        ],
      },
      {
        layout: "content",
        title: chinese ? "证据摘要" : "Evidence summary",
        body:
          first.length > 0
            ? first.map(({ source, text }) => `[${source.id}] ${text}`)
            : [
                chinese
                  ? "搜索来源只提供了有限摘要，请打开来源页复核。"
                  : "Search results only provided limited summaries; inspect the linked sources.",
              ],
        notes: research.sources
          .map((source) => `[${source.id}] ${source.url}`)
          .join("\n"),
      },
      {
        layout: "content",
        title: chinese ? "来源与后续核查" : "Sources and next checks",
        body:
          second.length > 0
            ? second.map(({ source, text }) => `[${source.id}] ${text}`)
            : research.sources.map(
                (source) =>
                  `[${source.id}] ${source.title} — ${source.domain}${source.fetched ? "" : chinese ? "（仅搜索摘要）" : " (search snippet only)"}`,
              ),
        notes: [
          ...research.warnings,
          chinese
            ? "这些内容是来源摘录，不是自动完成的综合结论。"
            : "These are source excerpts rather than a completed synthesis.",
        ].join("\n"),
      },
    ],
  };
}

/**
 * Rescue a PPT job when the model provider ends without submitting a file.
 * The fallback uses only trusted extracted PDF text and byte-identical source
 * figure assets, then goes through the same builder and validation as DSH.
 */
export async function buildFallbackPptx(
  workspace: FallbackWorkspace,
  prompt = "",
  research?: ResearchResult,
) {
  const root = workspace.directory;
  const finalPath = path.join(root, "final.pptx");
  if (await exists(finalPath)) {
    try {
      const validated = await runPython(root, [
        "scripts/pptx_native.py",
        "validate",
        "final.pptx",
      ]);
      const report = JSON.parse(validated.stdout);
      if (!report.errors?.length) return { created: false, validation: report };
    } catch {
      // Replace an invalid or partial model output with the deterministic build.
    }
  }
  const manifest = JSON.parse(
    await readFile(path.join(root, "sources.json"), "utf8"),
  ) as SourceManifest;
  const assets = manifest.pdfAssets || [];
  const textInputs = (manifest.inputs || []).filter(
    (input) => input.mime === "text/plain",
  );
  let sourceText = "";
  for (const input of textInputs) {
    sourceText += `\n${await readFile(path.join(root, input.path), "utf8")}`;
    if (sourceText.length >= 400_000) break;
  }
  const inputName =
    manifest.inputs?.find((input) => /\.pdf$/i.test(input.name))?.name ||
    "Presentation";
  const plan =
    research && research.sources.length
      ? researchFallbackPlan(prompt, research)
      : fallbackPlan(prompt, sourceText, assets, inputName);
  await writeFile(
    path.join(root, "plan.json"),
    JSON.stringify(plan, null, 2),
    "utf8",
  );
  await runPython(root, [
    "scripts/pptx_native.py",
    "build",
    "template.pptx",
    "plan.json",
    "sources.json",
    "final.pptx",
  ]);
  const validated = await runPython(root, [
    "scripts/pptx_native.py",
    "validate",
    "final.pptx",
  ]);
  const validation = JSON.parse(validated.stdout);
  if (validation.errors?.length) {
    throw Error(
      `确定性备用生成未通过 PPTX 校验：${validation.errors.slice(0, 3).join("；")}`,
    );
  }
  return { created: true, validation };
}
