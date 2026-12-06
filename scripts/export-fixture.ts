import sharp from "sharp";
import { put } from "../src/store.js";
import { mkdir, writeFile } from "node:fs/promises";
import { exportPptx } from "../src/pptx.js";
import { initDb, closeDb, query, id, hash } from "../src/db.js";
await initDb();
await mkdir(".data/verification", { recursive: true });
if (process.env.NODE_ENV === "production")
  throw Error("Non-AI fixtures are for local verification only");
const owner = id(),
  pid = id(),
  aid = id(),
  imageKey = `attachments/${pid}/${aid}`;
await query("INSERT INTO sessions(id,token_hash) VALUES($1,$2)", [
  owner,
  hash(id()),
]);
await query(
  "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'slides','Non-AI Office fixture')",
  [pid, owner],
);
const image = await sharp(
  Buffer.from(
    '<svg width="640" height="360" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="360" fill="#cdec9f"/><rect x="60" y="80" width="220" height="200" rx="18" fill="#214b32"/><circle cx="440" cy="180" r="92" fill="#547b56"/></svg>',
  ),
)
  .webp()
  .toBuffer();
await put(imageKey, image, "image/webp");
await query(
  "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,normalized) VALUES($1,$2,'fixture.webp','image/webp',$3,$4,$5,'ready',$6)",
  [
    aid,
    pid,
    image.length,
    hash(image),
    imageKey,
    JSON.stringify({ kind: "image", text: "Non-AI geometry", warnings: [] }),
  ],
);
const deck = {
  kind: "slides" as const,
  schemaVersion: 1 as const,
  title: "Forma 导出验收样本（非 AI 生成）",
  theme: {
    name: "深绿",
    background: "#142218",
    foreground: "#F3F5EE",
    accent: "#CDEC9F",
  },
  slides: [
    {
      id: "s1",
      layout: "cover" as const,
      title: "让想法成为作品",
      body: [
        "可编辑演示文稿导出验收",
        "这份样本是人工测试数据，不是 AI 生成结果",
      ],
      secondary: [],
    },
    {
      id: "s2",
      layout: "two-column" as const,
      title: "共享数据，两种渲染",
      body: ["网页预览使用统一内容", "PPTX 保留原生文本与形状"],
      secondary: ["版本固定，避免导出串线", "最终仍需实际软件验收"],
    },
    {
      id: "image",
      layout: "image" as const,
      title: "图片兼容性验收",
      body: ["WebP 输入转为嵌入式 PNG", "原生文本与图片可分别选择"],
      secondary: [],
      imageId: aid,
    },
    {
      id: "s3",
      layout: "summary" as const,
      title: "下一步：验证真实用户流程",
      body: ["接通真实模型", "连续修改后检查内容一致", "完成公网新访客验收"],
      secondary: [],
    },
  ],
};
await writeFile(
  ".data/verification/pptx-fixture.pptx",
  await exportPptx(deck, pid),
);
await closeDb();
console.log("Saved explicit non-AI fixture");
