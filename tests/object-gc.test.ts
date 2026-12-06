import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "forma-gc-"));
const { initDb, query, id, closeDb, dataRoot } = await import("../src/db.js");
const { put, get } = await import("../src/store.js");
const { collectOrphans, objectIdentity } = await import("../src/object-gc.js");
await initDb();
after(async () => {
  await closeDb();
  await rm(process.env.DATA_DIR!, { recursive: true, force: true });
});
async function old(key: string) {
  await put(key, "fixture");
  const date = new Date(Date.now() - 48 * 3600000);
  await utimes(path.join(dataRoot, "objects", key), date, date);
  return key;
}
test("orphan policy recognizes only platform-owned immutable key shapes", async () => {
  const p = id(),
    v = id();
  assert.deepEqual(objectIdentity("versions/" + p + "/" + v + ".json"), {
    projectId: p,
  });
  for (const key of [
    "versions/" + p + "/" + v + ".pptx",
    "native-previews/" + p + "/" + v + "/0.png",
    "sandbox-bundles/" + p + "/" + v + ".zip",
    "sandbox-qa/" + p + "/" + v + "/0.png",
  ])
    assert.deepEqual(objectIdentity(key), { projectId: p }, key);
  for (const key of [
    "../secrets",
    "versions/unknown.json",
    "exports/not-an-id/out.pptx",
    "private/notes.txt",
  ])
    assert.equal(objectIdentity(key), null);
  await assert.rejects(() => collectOrphans({ graceHours: 1 }), /24小时/);
  await assert.rejects(() => collectOrphans({ limit: 0 }), /候选/);
});
test("dry-run retains references, conflict candidates, new objects and active lanes; apply removes only stale orphans", async () => {
  const sid = id(),
    p = id(),
    vid = id(),
    aid = id(),
    eid = id(),
    rid = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$2)", [sid, id()]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'slides','gc fixture')",
    [p, sid],
  );
  const version = await old("versions/" + p + "/" + vid + ".json");
  const nativePptx = await old("versions/" + p + "/" + vid + ".pptx"),
    nativePreview = await old(
      "native-previews/" + p + "/" + vid + "/0.png",
    ),
    sandboxBundle = await old(
      "sandbox-bundles/" + p + "/" + vid + ".zip",
    ),
    sandboxQa = await old(
      "sandbox-qa/" + p + "/" + vid + "/0.png",
    );
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title,native_pptx_key,native_preview_keys,sandbox_bundle_key,sandbox_qa_keys) VALUES($1,$2,$3,'h','[]','fixture',$4,$5,$6,$7)",
    [
      vid,
      p,
      version,
      nativePptx,
      JSON.stringify([nativePreview]),
      sandboxBundle,
      JSON.stringify([sandboxQa]),
    ],
  );
  const source = await old("attachments/" + p + "/" + aid);
  const asset = await old(
    "attachment-assets/" + p + "/" + aid + "/" + id() + "/0.png",
  );
  await query(
    "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,normalized) VALUES($1,$2,'x.png','image/png',7,'h',$3,'ready',$4)",
    [aid, p, source, JSON.stringify({ images: [{ objectKey: asset }] })],
  );
  const exp = await old("exports/" + eid + "/" + id() + ".pptx");
  await query(
    "INSERT INTO exports(id,project_id,version_id,exporter,status,object_key) VALUES($1,$2,$3,'pptx-v2','succeeded',$4)",
    [eid, p, vid, exp],
  );
  const candidate = await old("versions/" + p + "/" + id() + ".json");
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem) VALUES($1,$2,0,'{}','conflicted','committing',$3)",
    [rid, p, id()],
  );
  await query(
    "INSERT INTO events(run_id,seq,type,payload) VALUES($1,1,'conflicted',$2)",
    [rid, JSON.stringify({ candidateKey: candidate })],
  );
  const orphan = await old("versions/" + p + "/" + id() + ".json"),
    orphanAsset = await old(
      "attachment-assets/" + p + "/" + aid + "/" + id() + "/1.png",
    ),
    orphanQa = await old("sandbox-qa/" + p + "/" + id() + "/0.png"),
    unknown = await old("private/operator-note.txt");
  const fresh = "versions/" + p + "/" + id() + ".json";
  await put(fresh, "new");
  const dry = await collectOrphans();
  assert.equal(dry.eligible, 3);
  assert.equal(dry.deleted, 0);
  assert.equal((await get(orphan)).toString(), "fixture");
  await query("UPDATE projects SET active_run=$2 WHERE id=$1", [p, rid]);
  assert.equal((await collectOrphans({ apply: true })).deleted, 0);
  await query("UPDATE projects SET active_run=NULL WHERE id=$1", [p]);
  await query("UPDATE attachments SET status='processing' WHERE id=$1", [aid]);
  assert.equal((await collectOrphans({ apply: true })).deleted, 0);
  await query("UPDATE attachments SET status='ready' WHERE id=$1", [aid]);
  await query("UPDATE exports SET status='running' WHERE id=$1", [eid]);
  assert.equal((await collectOrphans({ apply: true })).deleted, 0);
  await query("UPDATE exports SET status='succeeded' WHERE id=$1", [eid]);
  const applied = await collectOrphans({ apply: true });
  assert.equal(applied.deleted, 3);
  await assert.rejects(() => get(orphan));
  await assert.rejects(() => get(orphanAsset));
  await assert.rejects(() => get(orphanQa));
  for (const key of [
    version,
    nativePptx,
    nativePreview,
    sandboxBundle,
    sandboxQa,
    source,
    asset,
    exp,
    candidate,
    unknown,
    fresh,
  ])
    assert.ok((await get(key)).length);
  assert.equal((await collectOrphans({ apply: true })).deleted, 0);
});
