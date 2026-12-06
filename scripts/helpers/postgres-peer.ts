/** Opt-in verification peer: executes real application operations in a separate process. */
import { initDb, closeDb } from "../../src/db.js";
import {
  createRun,
  processRun,
  recover,
  commitGeneratedVersion,
} from "../../src/jobs.js";
import { reserveModelBudget } from "../../src/budget.js";
process.once("message", async (message: any) => {
  try {
    let value: unknown;
    switch (message.action) {
      case "init":
        await initDb();
        value = true;
        break;
      case "admit":
        value = await createRun(message.project, message.owner, message.body);
        break;
      case "budget":
        value = (
          await reserveModelBudget(message.run, 100, "non-ai-fixture")
        ).toString();
        break;
      case "work":
        value = await processRun();
        break;
      case "recover":
        await recover();
        value = true;
        break;
      case "commit":
        value = await commitGeneratedVersion(
          message.run,
          message.project,
          message.candidate,
        );
        break;
      default:
        throw Error("unknown verification action");
    }
    process.send?.({ ok: true, value });
  } catch (error) {
    process.send?.({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await closeDb();
    process.disconnect?.();
  }
});
process.send?.({ ready: true });
