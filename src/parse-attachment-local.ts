import { Worker } from "node:worker_threads";
import type { Normalized } from "./attachments.js";
/** Local development adapter and parser-service execution lane; not an OS sandbox by itself. */
export function parseAttachmentLocally(
  name: string,
  bytes: Buffer,
): Promise<Normalized> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./attachment-worker.ts", import.meta.url),
      {
        workerData: { name, bytes },
        execArgv: ["--import", "tsx"],
        env: {
          PATH: process.env.PATH || "",
          SystemRoot: process.env.SystemRoot || "",
          TEMP: process.env.TEMP || "/tmp",
          TMP: process.env.TMP || "/tmp",
          HOME: "/tmp",
          NODE_ENV: "test",
        },
        resourceLimits: {
          maxOldGenerationSizeMb: /\.pdf$/i.test(name) ? 512 : 192,
        },
      },
    );
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      void worker.terminate();
      reject(Error("附件处理超时，请拆分文件"));
    }, 30000);
    worker.once("message", (m) => {
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      m.ok ? resolve(m.result) : reject(Error(m.error));
    });
    worker.once("error", (e) => {
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (!settled) reject(Error("附件处理进程未返回结果（" + code + "）"));
    });
  });
}
