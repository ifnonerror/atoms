/** Isolated visual/interaction fixture: actual production slides component, no model or DB. */
import { build } from "esbuild";
import { createServer } from "node:http";
if (process.env.NODE_ENV === "production")
  throw Error("Non-AI fixtures are local only");
const fixture = {
  kind: "slides",
  schemaVersion: 1,
  title: "播放验收 · 非 AI 生成",
  theme: {
    name: "Dark",
    background: "#142218",
    foreground: "#F3F5EE",
    accent: "#CDEC9F",
  },
  slides: [
    {
      id: "1",
      layout: "cover",
      title: "让想法成为作品",
      body: ["这是非 AI 播放测试夹具", "实际组件：缩略图、键盘与退出"],
      secondary: [],
    },
    {
      id: "2",
      layout: "two-column",
      title: "从预览进入播放",
      body: ["固定开始播放时的版本", "左右方向键切换页面"],
      secondary: ["Esc 返回工作台", "保留退出时的页码"],
    },
    {
      id: "table",
      layout: "table",
      title: "交付阶段对比",
      body: [],
      secondary: [],
      table: {
        columns: ["阶段", "主要交付", "状态"],
        rows: [
          ["第一期", "网页构建与保存", "待真实验收"],
          ["第二期", "演示文稿与导出", "正在完善"],
        ],
      },
    },
    {
      id: "3",
      layout: "summary",
      title: "验收不等于完成",
      body: ["真实 AI 和公网门禁仍未通过", "此页面没有模型、数据库或密钥"],
      secondary: [],
    },
  ],
};
const result = await build({
  stdin: {
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{SlidesPreview}from'./src/web/slides-preview.tsx';import{ThemePicker}from'./src/web/theme-picker.tsx';import{applyTheme}from'./src/themes.ts';import'./src/web/style.css';function Fixture(){const[i,set]=useState(0);const[t,setTheme]=useState('');const[d,setDeck]=useState(${JSON.stringify(fixture)});const[v,setVersion]=useState(1);return <main style={{padding:24,width:'90vw',maxWidth:1100,margin:'auto'}}><h1>NON-AI · 播放组件验收</h1><p>这是隔离测试页，不是 AI 生成或生产验收。</p><ThemePicker value={t} onChange={setTheme}/><button disabled={!t} onClick={()=>{setDeck(applyTheme(d,t));setVersion(v+1)}}>应用测试主题（非模型）</button><p>此按钮仅测试共享主题函数，不代表生产生成链路。</p><SlidesPreview deck={d} version={'fixture-v'+v} index={i} onIndexChange={set}/></main>}createRoot(document.getElementById('root')).render(<Fixture/>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  outdir: "fixture",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const js = result.outputFiles!.find((f) => f.path.endsWith(".js"))!.text;
const css = result.outputFiles!.find((f) => f.path.endsWith(".css"))!.text;
const app = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/fixture.js") {
    res.setHeader("Content-Type", "application/javascript");
    res.end(js);
  } else if (req.url === "/fixture.css") {
    res.setHeader("Content-Type", "text/css");
    res.end(css);
  } else if (req.url === "/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Non-AI playback verification</title><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>',
    );
  } else {
    res.statusCode = 404;
    res.end();
  }
});
const port = Number(process.env.FIXTURE_PORT || 4325);
app.listen(port, "127.0.0.1", () =>
  console.log(`Explicit non-AI component fixture: http://127.0.0.1:${port}`),
);
