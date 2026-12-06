import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDirectory = await mkdtemp(
  path.join(os.tmpdir(), "forma-background-fixture-"),
);
process.env.DATA_DIR = dataDirectory;
process.env.NO_LISTEN = "true";
process.env.RUN_WORKER = "false";

const { app } = await import("../src/server.js");
const { query, closeDb, id, hash } = await import("../src/db.js");
const { put } = await import("../src/store.js");

const sourceRoot = path.resolve(
  ".data/visual-v3-live/objects/versions/2e4fd13d-a3c1-4072-9648-7f99776d9db5",
);
const artifact = JSON.parse(
  await readFile(
    path.join(
      sourceRoot,
      "9b7ca547-1fa6-462f-8f3b-c8f8d1888d80.json",
    ),
    "utf8",
  ),
);
const pptx = await readFile(
  path.join(
    sourceRoot,
    "9b7ca547-1fa6-462f-8f3b-c8f8d1888d80.pptx",
  ),
);
const session = await app.inject({
  method: "POST",
  url: "/api/session",
  payload: {},
});
const cookie = session.cookies
  .map((item) => `${item.name}=${item.value}`)
  .join("; ");
const project = await app.inject({
  method: "POST",
  url: "/api/projects",
  headers: { cookie },
  payload: { kind: "slides", title: artifact.title },
});
const projectId = project.json().id;
const versionId = id();
const objectKey = `versions/${projectId}/${versionId}.json`;
const pptxKey = `versions/${projectId}/${versionId}.pptx`;
await Promise.all([
  put(objectKey, JSON.stringify(artifact), "application/json"),
  put(
    pptxKey,
    pptx,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ),
]);
await query(
  "INSERT INTO versions(id,project_id,object_key,hash,checks,title,native_pptx_key) VALUES($1,$2,$3,$4,$5,$6,$7)",
  [
    versionId,
    projectId,
    objectKey,
    hash(JSON.stringify(artifact)),
    "[]",
    artifact.title,
    pptxKey,
  ],
);
await query(
  "UPDATE projects SET current_version=$2,revision=1 WHERE id=$1",
  [projectId, versionId],
);
await app.listen({ port: 4331, host: "127.0.0.1" });
console.log(
  JSON.stringify({
    url: `http://127.0.0.1:4331/?project=${projectId}`,
    cookie,
  }),
);
const stop = async () => {
  await app.close();
  await closeDb();
  process.exit(0);
};
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
await new Promise(() => {});
