import { spawn } from "node:child_process";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  budgetConfig,
  requestCeiling,
  usdMicros,
} from "../src/budget-config.js";
const testDir = await mkdtemp(path.join(os.tmpdir(), "forma-budget-"));
process.env.MODEL_MAX_OUTPUT_TOKENS = "12000";
process.env.DATA_DIR = testDir;
process.env.DATABASE_URL = "";
const { query, initDb, closeDb, id } = await import("../src/db.js");
const { reserveModelBudget } = await import("../src/budget.js");
await initDb();
after(async () => {
  await closeDb();
  assert.equal(path.dirname(path.resolve(testDir)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(testDir).startsWith("forma-budget-"));
  await rm(testDir, { recursive: true, force: true });
});
function configure(total = "0.398", perRequest = "1") {
  Object.assign(process.env, {
    MODEL_TOTAL_BUDGET_USD: total,
    MODEL_REQUEST_LIMIT_USD: perRequest,
    MODEL_INPUT_USD_PER_MTOK: "3",
    MODEL_OUTPUT_USD_PER_MTOK: "15",
  });
}
async function run() {
  const owner = id(),
    pid = id(),
    rid = id(),
    claim = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','budget fixture')",
    [pid, owner],
  );
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,0,'{}','running','generating',$1,$3,now()+interval '1 minute')",
    [rid, pid, claim],
  );
  return { id: rid, claim };
}
test("USD amounts and conservative request ceiling use exact integer arithmetic", () => {
  assert.equal(usdMicros("0.000001", "amount"), 1n);
  for (const invalid of ["NaN", "1e2", "-1", "0.0000001", " 1", "Infinity"])
    assert.throws(() => usdMicros(invalid, "amount"));
  configure();
  assert.equal(requestCeiling(100, budgetConfig()), 198330n);
  assert.throws(() => requestCeiling(1.5, budgetConfig()));
  assert.throws(() => requestCeiling(0, budgetConfig()));
  assert.throws(() => budgetConfig({ MODEL_TOTAL_BUDGET_USD: "1" }));
});
test("concurrent reservations cannot overspend and replay cannot double dispatch", async () => {
  configure();
  const jobs = await Promise.all([run(), run(), run()]);
  const results = await Promise.allSettled(
    jobs.map((j) => reserveModelBudget(j, 100, "fixture-model")),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  const rows = (await query("SELECT * FROM model_budget")).rows;
  assert.equal(rows.length, 2);
  assert.equal(
    rows.reduce((sum, r) => sum + BigInt(r.reserved_micros), 0n),
    396660n,
  );
  const reserved = jobs.find((j) => rows.some((r) => r.run_id === j.id))!;
  await assert.rejects(
    reserveModelBudget(reserved, 100, "fixture-model"),
    /重复调用/,
  );
  // Unknown provider outcomes never restore capacity after interruption.
  await query("UPDATE runs SET status='interrupted',claim=NULL WHERE id=$1", [
    reserved.id,
  ]);
  assert.equal(
    (await query("SELECT count(*)::int n FROM model_budget")).rows[0].n,
    2,
  );
  await assert.rejects(
    reserveModelBudget(await run(), 100, "fixture-model"),
    /总预算/,
  );
});
test("single-request ceiling, invalid token counts and expired claims fail before reservation", async () => {
  configure("10", "0.1");
  const j = await run();
  await assert.rejects(reserveModelBudget(j, 100, "fixture-model"), /单次上限/);
  configure("10", "1");
  await assert.rejects(reserveModelBudget(j, NaN, "fixture-model"), /计数响应/);
  await query(
    "UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=$1",
    [j.id],
  );
  await assert.rejects(reserveModelBudget(j, 100, "fixture-model"), /执行权/);
  assert.equal(
    (
      await query("SELECT count(*)::int n FROM model_budget WHERE run_id=$1", [
        j.id,
      ])
    ).rows[0].n,
    0,
  );
});

test(
  "reservation ledger survives an actual process restart without restoring budget",
  { timeout: 40000 },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "forma-budget-restart-"));
    const script =
      "const {query,initDb,closeDb,id}=await import('./src/db.ts');const {reserveModelBudget}=await import('./src/budget.ts');await initDb();try{if(process.env.PHASE==='reserve'){const owner=id(),pid=id(),rid=id(),claim=id();await query('INSERT INTO sessions(id,token_hash) VALUES($1,$1)',[owner]);await query(\"INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','restart fixture')\",[pid,owner]);await query(\"INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,0,'{}','running','generating',$1,$3,now()+interval '1 minute')\",[rid,pid,claim]);await reserveModelBudget({id:rid,claim},100,'restart-fixture');}else{const rows=(await query('SELECT * FROM model_budget')).rows;if(rows.length!==1||BigInt(rows[0].reserved_micros)!==198330n)throw Error('ledger lost');const run=(await query('SELECT id,claim FROM runs')).rows[0];try{await reserveModelBudget(run,100,'restart-fixture');throw Error('unexpected replay')}catch(e){if(!e.message.includes('重复调用'))throw e}console.log('restart-budget-retained')}}finally{await closeDb()}";
    async function child(mode: string) {
      return new Promise<string>((resolve, reject) => {
        const p = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", script],
          {
            cwd: process.cwd(),
            windowsHide: true,
            env: {
              ...process.env,
              DATA_DIR: dir,
              PHASE: mode,
              MODEL_TOTAL_BUDGET_USD: "0.2",
              MODEL_REQUEST_LIMIT_USD: "1",
              MODEL_INPUT_USD_PER_MTOK: "3",
              MODEL_OUTPUT_USD_PER_MTOK: "15",
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        p.stdout.on("data", (d) => (output += d));
        p.stderr.on("data", (d) => (output += d));
        p.on("error", reject);
        p.on("exit", (code) =>
          code === 0 ? resolve(output) : reject(Error(output)),
        );
      });
    }
    try {
      await child("reserve");
      assert.match(await child("reopen"), /restart-budget-retained/);
    } finally {
      assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith("forma-budget-restart-"));
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 200,
      });
    }
  },
);

test("explicit unmetered mode skips prices/caps but still fences replay and stale claims", async () => {
  const { monetaryBudgetEnabled } = await import("../src/budget-config.js");
  const { claimUnmeteredDispatch } = await import("../src/budget.js");
  assert.equal(monetaryBudgetEnabled({}), true);
  assert.equal(monetaryBudgetEnabled({ MODEL_BUDGET_MODE: "disabled" }), false);
  assert.throws(() => monetaryBudgetEnabled({ MODEL_BUDGET_MODE: "typo" }));
  const j = await run();
  const results = await Promise.allSettled([
    claimUnmeteredDispatch(j, "fixture-unmetered"),
    claimUnmeteredDispatch(j, "fixture-unmetered"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const row = (
    await query("SELECT * FROM model_budget WHERE run_id=$1", [j.id])
  ).rows[0];
  assert.equal(BigInt(row.reserved_micros), 0n);
  const stale = await run();
  await query(
    "UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=$1",
    [stale.id],
  );
  await assert.rejects(claimUnmeteredDispatch(stale, "fixture"), /执行权/);
});
