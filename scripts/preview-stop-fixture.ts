/** Local component acceptance only. Explicit non-AI artifact, no model/DB/session credentials. */
import { build } from "esbuild";
import { createServer } from "node:http";
if (process.env.NODE_ENV === "production")
  throw Error("Local non-AI fixture only");
const artifact = {
  kind: "web_app",
  schemaVersion: 1,
  title: "Non-AI preview stop fixture",
  html: '<main><small>非 AI 组件验收样例</small><h1>预览停止与恢复</h1><label for="task">测试内容</label><input id="task"><button id="save">保存</button><p id="status" role="status">读取中</p></main>',
  css: "body{background:#f4f5ef;color:#203024;font-family:system-ui;padding:24px}input,button{padding:12px;margin:8px}small{color:#637560}",
  js: '(async()=>{const el=document.querySelector("#status");el.textContent=await projectData.get("value")||"尚未保存";document.querySelector("#save").onclick=async()=>{const v=document.querySelector("#task").value;await projectData.set("value",v);el.textContent=v;};})();',
};
const compiled = await build({
  stdin: {
    contents: `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {WebPreview} from './src/web/web-preview.tsx';import './src/web/style.css';function Fixture(){const [error,setError]=useState('');return <main style={{padding:20,maxWidth:950,margin:'auto'}}><h1>非 AI 组件验收 · 停止/重载</h1><div className="preview-wrap"><WebPreview artifact={${JSON.stringify(artifact)}} pid="fixture" version="fixture-version" onError={setError}/></div><p role="alert">{error}</p></main>}createRoot(document.getElementById('root')).render(<Fixture/>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  outdir: "out",
  define: {
    "import.meta.env.VITE_PREVIEW_ORIGIN": JSON.stringify(
      "http://127.0.0.1:4312",
    ),
  },
});
const js = compiled.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
const css = compiled.outputFiles.find((f) => f.path.endsWith(".css"))!.text;
let saved: unknown = null;
const server = createServer(async (req, res) => {
  if (!["127.0.0.1:4311", "localhost:4311"].includes(req.headers.host || "")) {
    res.writeHead(403).end();
    return;
  }
  if (req.url === "/fixture.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(js);
    return;
  }
  if (req.url === "/fixture.css") {
    res.setHeader("Content-Type", "text/css");
    res.end(css);
    return;
  }
  if (req.url === "/api/projects/fixture/data/value") {
    if (req.method === "PUT") {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 66000) {
          res.writeHead(413).end();
          return;
        }
      }
      saved = JSON.parse(body).value;
    }
    if (req.method === "DELETE") saved = null;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ value: saved }));
    return;
  }
  if (req.url !== "/") {
    res.writeHead(404).end();
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>',
  );
});
server.listen(4311, "127.0.0.1", () =>
  console.log(
    "NON-AI isolated production component fixture http://localhost:4311; process-memory storage only",
  ),
);
