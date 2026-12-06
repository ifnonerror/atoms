import { parentPort, workerData } from "node:worker_threads";
import { normalize } from "./attachments.js";
try {
  parentPort!.postMessage({
    ok: true,
    result: await normalize(workerData.name, Buffer.from(workerData.bytes)),
  });
} catch (e) {
  parentPort!.postMessage({
    ok: false,
    error: e instanceof Error ? e.message : "附件解析失败",
  });
}
