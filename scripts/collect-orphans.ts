import { initDb, closeDb } from "../src/db.js";
import { initStore } from "../src/store.js";
import { collectOrphans } from "../src/object-gc.js";
const args = process.argv.slice(2);
if (args.some((a) => a !== "--apply"))
  throw Error("仅支持 --apply；默认只检查不删除");
try {
  await initDb();
  await initStore();
  console.log(
    JSON.stringify({
      apply: args.includes("--apply"),
      ...(await collectOrphans({ apply: args.includes("--apply") })),
    }),
  );
} finally {
  await closeDb();
}
