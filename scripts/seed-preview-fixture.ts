import { initDb, query, id, hash, closeDb } from "../src/db.js";
import { put } from "../src/store.js";
import { validateArtifact } from "../src/validate.js";
if (process.env.NODE_ENV === "production")
  throw Error("Fixture seeding is local verification only");
const ownerProject = process.argv[2];
if (!ownerProject)
  throw Error(
    "Pass an existing local visitor project ID; no session secrets are printed",
  );
await initDb();
try {
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [ownerProject])
  ).rows[0]?.owner_id;
  if (!owner) throw Error("Local visitor project not found");
  const artifact = {
    kind: "web_app",
    schemaVersion: 1,
    title: "验收样例 · 非 AI 生成 · 数据桥",
    html: '<main><small>NON-AI VERIFICATION FIXTURE</small><h1>隔离预览 · 数据桥验收</h1><p>这是确定性测试样例，不代表真实 AI 生成结果。</p><label for="task">验收任务</label><input id="task" placeholder="输入一条验收任务"><button id="add">保存任务</button><p id="status" role="status">正在读取已保存数据…</p><ul id="list"></ul></main>',
    css: "body{margin:0;background:#f3f6ed;color:#193021;font-family:system-ui}main{max-width:560px;margin:48px auto;padding:32px}small{letter-spacing:.1em;color:#52714f}h1{font-size:28px}label{display:block;margin-top:28px}input{box-sizing:border-box;padding:14px;width:100%;border:1px solid #a3b89f;border-radius:8px;margin:10px 0}button{border:0;background:#214b32;color:white;border-radius:8px;padding:14px 24px;cursor:pointer}li{padding:12px;background:white;border-radius:8px;margin-top:8px}",
    js: `(async()=>{const input=document.querySelector('#task'),list=document.querySelector('#list'),status=document.querySelector('#status'),button=document.querySelector('#add');let tasks=await window.projectData.get('tasks')||[];const render=()=>{list.replaceChildren(...tasks.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));status.textContent='已保存 '+tasks.length+' 条任务';};render();button.addEventListener('click',async()=>{if(!input.value.trim())return;button.disabled=true;try{const next=[...tasks,input.value.trim()];await window.projectData.set('tasks',next);tasks=next;input.value='';render();}catch(e){status.textContent=e.message;}finally{button.disabled=false;}});})();`,
  };
  const { checks } = await validateArtifact(artifact);
  const pid = id(),
    vid = id(),
    key = `versions/${pid}/${vid}.json`,
    serialized = JSON.stringify(artifact);
  await put(key, serialized, "application/json");
  await query(
    "INSERT INTO projects(id,owner_id,kind,title,current_version,revision) VALUES($1,$2,'web_app',$3,$4,1)",
    [pid, owner, artifact.title, vid],
  );
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,$5,$6)",
    [vid, pid, key, hash(serialized), JSON.stringify(checks), artifact.title],
  );
  await query(
    "INSERT INTO messages(id,project_id,role,content) VALUES($1,$2,'assistant',$3)",
    [
      id(),
      pid,
      "本项目由本地验收脚本创建，是非 AI 测试样例，仅用于检查沙箱与持久化。",
    ],
  );
  console.log(JSON.stringify({ fixtureProject: pid, label: artifact.title }));
} finally {
  await closeDb();
}
