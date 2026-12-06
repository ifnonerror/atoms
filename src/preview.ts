import Fastify from "fastify";
import JSZip from "jszip";
import path from "node:path";
import { query } from "./db.js";
import { get } from "./store.js";

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};
const bridge = `<script>(()=>{let port,initialized=false;const expected=location.hash.slice(1),pending=new Map();let n=0,resolveReady;const ready=new Promise(r=>resolveReady=r);const call=(method,key,value)=>ready.then(p=>new Promise((resolve,reject)=>{if(pending.size>=32){reject(Error('Too many concurrent data operations'));return;}const id=++n;const timer=setTimeout(()=>{pending.delete(id);reject(Error('Data operation timed out'));},15000);pending.set(id,{resolve,reject,timer});p.postMessage({type:'data',id,method,key,value});}));Object.defineProperty(window,'projectData',{value:Object.freeze({get:key=>call('get',key),set:(key,value)=>call('set',key,value),remove:key=>call('remove',key)}),writable:false});window.addEventListener('message',e=>{if(initialized||e.source!==parent||e.data?.type!=='init'||e.data?.nonce!==expected||!e.ports[0])return;initialized=true;port=e.ports[0];resolveReady(port);port.onmessage=({data:d})=>{if(d.type==='result'){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(d.error)):p.resolve(d.value);}}};window.addEventListener('error',e=>port.postMessage({type:'runtime-error',message:String(e.message).slice(0,500)}));window.addEventListener('unhandledrejection',e=>port.postMessage({type:'runtime-error',message:String(e.reason?.message||e.reason).slice(0,500)}));port.postMessage({type:'loaded'});},{once:false});})();</script>`;
/** CSP source list for the workbench origins allowed to embed a preview. */
export function previewAncestors(env: NodeJS.ProcessEnv = process.env) {
  if (env.APP_ORIGIN?.trim()) return env.APP_ORIGIN.trim();
  const port = env.PORT?.trim() || "4310";
  const origins = [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ];
  // The local preview lifecycle fixture runs beside the default workbench.
  if (port === "4310") origins.push("http://localhost:4311");
  return origins.join(" ");
}
export async function startPreview() {
  const ancestors = previewAncestors();
  const app = Fastify();
  const sandbox = async (req: any, reply: any) => {
    const token = String(req.params.token || "");
    if (!/^[a-f0-9-]{36}$/.test(token))
      return reply.code(404).send("Not found");
    const version = (
      await query(
        "SELECT sandbox_bundle_key,sandbox_entry FROM versions WHERE preview_token=$1",
        [token],
      )
    ).rows[0];
    if (!version?.sandbox_bundle_key) return reply.code(404).send("Not found");
    const wildcard = String(req.params["*"] || "").replace(/^\/+/, "");
    const relative = path.posix.normalize(
      wildcard || version.sandbox_entry || "index.html",
    );
    if (
      !relative ||
      relative.startsWith("../") ||
      relative.includes("\\") ||
      relative.startsWith("/")
    )
      return reply.code(400).send("Invalid path");
    const zip = await JSZip.loadAsync(await get(version.sandbox_bundle_key));
    const file = zip.file(relative);
    if (!file) return reply.code(404).send("Not found");
    let bytes = await file.async("nodebuffer");
    if (relative.endsWith(".html")) {
      const html = bytes.toString("utf8");
      bytes = Buffer.from(
        html.includes("<head>")
          ? html.replace("<head>", `<head>${bridge}`)
          : html.includes("</head>")
            ? html.replace("</head>", `${bridge}</head>`)
            : bridge + html,
        "utf8",
      );
    }
    return reply
      .header(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${ancestors}`,
      )
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .type(
        mime[path.posix.extname(relative).toLowerCase()] ||
          "application/octet-stream",
      )
      .send(bytes);
  };
  app.get("/sandbox/:token", sandbox);
  app.get("/sandbox/:token/", sandbox);
  app.get("/sandbox/:token/*", sandbox);
  app.get("/shell", async (req, reply) =>
    reply
      .header(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " +
          ancestors,
      )
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .type("text/html")
      .send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>
(()=>{let initialized=false;const expected=location.hash.slice(1);window.addEventListener('message',e=>{if(initialized||e.source!==parent||e.data?.type!=='init'||e.data?.nonce!==expected||!e.ports[0])return;initialized=true;const port=e.ports[0],pending=new Map();let n=0;const call=(method,key,value)=>new Promise((resolve,reject)=>{if(pending.size>=32){reject(Error('同时进行的数据操作过多'));return;}const id=++n;const timer=setTimeout(()=>{pending.delete(id);reject(Error('数据操作超时'));},15000);pending.set(id,{resolve,reject,timer});port.postMessage({type:'data',id,method,key,value});});Object.defineProperty(window,'projectData',{value:Object.freeze({get:key=>call('get',key),set:(key,value)=>call('set',key,value),remove:key=>call('remove',key)}),writable:false});port.onmessage=({data:d})=>{if(d.type==='result'){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(d.error)):p.resolve(d.value);}}};window.addEventListener('error',e=>port.postMessage({type:'runtime-error',message:String(e.message).slice(0,500)}));window.addEventListener('unhandledrejection',e=>port.postMessage({type:'runtime-error',message:String(e.reason?.message||e.reason).slice(0,500)}));const a=e.data.artifact;document.body.innerHTML=a.html;const style=document.createElement('style');style.textContent=a.css;document.head.append(style);const script=document.createElement('script');script.textContent=a.js;document.body.append(script);port.postMessage({type:'loaded'});},{once:false});})();
</script></body></html>`),
  );
  await app.listen({
    port: Number(process.env.PREVIEW_PORT || 4312),
    host: "0.0.0.0",
  });
  return app;
}
