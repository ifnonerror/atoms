import { initDb, closeDb } from "./db.js";
import { initStore } from "./store.js";
import { startWorker } from "./jobs.js";
await initDb();
await initStore();
if (!process.env.DATABASE_URL)
  throw Error("独立 Worker 需要 PostgreSQL，本地嵌入数据库请使用单进程");
const stop = startWorker();
let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await stop();
  await closeDb();
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
