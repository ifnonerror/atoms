import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const dir = await mkdtemp(path.join(os.tmpdir(), "forma-dsh-budget-"));
process.env.MODEL_MAX_OUTPUT_TOKENS = "12000";
process.env.DATA_DIR = dir;
process.env.DATABASE_URL = "";
const { initDb, closeDb, query, id } = await import("../src/db.js");
const { reserveAgentCall } = await import("../src/dsh/budget.js");
const { reserveModelBudget, claimUnmeteredDispatch } =
  await import("../src/budget.js");
await initDb();
after(async () => {
  await closeDb();
  assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith("forma-dsh-budget-"));
  await rm(dir, { recursive: true, force: true });
});
async function run() {
  const owner = id(),
    pid = id(),
    rid = id(),
    claim = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','fixture')",
    [pid, owner],
  );
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,0,'{}','running','generating',$1,$3,now()+interval '2 minutes')",
    [rid, pid, claim],
  );
  return { id: rid, claim };
}
test("DSH durable dispatch ledger rejects concurrent duplicates, gaps, expiry and cross-engine replay", async () => {
  process.env.MODEL_BUDGET_MODE = "disabled";
  const r = await run();
  const both = await Promise.allSettled([
    reserveAgentCall(r, 1, "fixture", 0),
    reserveAgentCall(r, 1, "fixture", 0),
  ]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1);
  await assert.rejects(reserveAgentCall(r, 3, "fixture", 0), /序号/);
  await assert.rejects(
    reserveAgentCall({ ...r, claim: id() }, 2, "fixture", 0),
    /执行权/,
  );
  await assert.rejects(claimUnmeteredDispatch(r, "fixture"), /重复/);
  await reserveAgentCall(r, 2, "fixture", 0);
  for (let ordinal = 3; ordinal <= 8; ordinal++)
    await reserveAgentCall(r, ordinal, "fixture", 0);
  assert.equal(
    (
      await query(
        "SELECT count(*)::int n FROM agent_model_calls WHERE run_id=$1",
        [r.id],
      )
    ).rows[0].n,
    8,
  );
  await query(
    "UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=$1",
    [r.id],
  );
  await assert.rejects(reserveAgentCall(r, 9, "fixture", 0), /执行权/);
  const old = await run();
  await claimUnmeteredDispatch(old, "fixture");
  await assert.rejects(reserveAgentCall(old, 1, "fixture", 0), /旧执行层/);
});
test("DSH reservations share monetary cap with historical single-dispatch charges", async () => {
  Object.assign(process.env, {
    MODEL_BUDGET_MODE: "limited",
    MODEL_TOTAL_BUDGET_USD: "0.4",
    MODEL_REQUEST_LIMIT_USD: "1",
    MODEL_INPUT_USD_PER_MTOK: "3",
    MODEL_OUTPUT_USD_PER_MTOK: "15",
  });
  const legacy = await run();
  await reserveModelBudget(legacy, 100, "fixture");
  const r = await run();
  await reserveAgentCall(r, 1, "fixture", 100);
  await assert.rejects(reserveAgentCall(r, 2, "fixture", 100), /总预算/);
  const cost = (
    await query(
      "SELECT reserved_micros::text cost FROM agent_model_calls WHERE run_id=$1",
      [r.id],
    )
  ).rows;
  assert.deepEqual(
    cost.map((x) => x.cost),
    ["198330"],
  );
});
