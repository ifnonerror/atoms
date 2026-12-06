import { assertRuntimeConfig } from "./config.js";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
assertRuntimeConfig();
export const dataRoot = path.resolve(process.env.DATA_DIR || ".data");
await mkdir(dataRoot, { recursive: true });
const embedded = process.env.DATABASE_URL
  ? null
  : new PGlite(path.join(dataRoot, "postgres"));
const pool = process.env.DATABASE_URL
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 3000,
    })
  : null;
// Idle sockets can fail outside a query when PostgreSQL restarts. pg removes
// that client; handle the event so the process survives and the next query
// opens a new connection. Never retry an uncertain transaction automatically.
pool?.on("error", (error: Error & { code?: string }) => {
  const code =
    typeof error.code === "string" && /^[A-Z0-9]{1,12}$/.test(error.code)
      ? error.code
      : "UNKNOWN";
  console.error("PostgreSQL idle connection lost", code);
});
export async function query<T = any>(
  sql: string,
  args: any[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const r: any = pool
    ? await pool.query(sql, args)
    : await embedded!.query(sql, args);
  return {
    rows: r.rows,
    rowCount: r.rowCount ?? r.affectedRows ?? r.rows.length,
  };
}
let tail: Promise<any> = Promise.resolve();
export async function tx<T>(fn: (q: typeof query) => Promise<T>): Promise<T> {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(async (sql, args = []) => {
        const r = await client.query(sql, args);
        return { rows: r.rows, rowCount: r.rowCount ?? 0 };
      });
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  const run = tail.then(() =>
    embedded!.transaction(async (t) =>
      fn(async (sql, args = []) => {
        const r: any = await t.query(sql, args);
        return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
      }),
    ),
  );
  tail = run.catch(() => {});
  return run;
}
export const id = () => randomUUID();
export const hash = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export async function initDb() {
  const migration = `
CREATE TABLE IF NOT EXISTS sessions(id text PRIMARY KEY, token_hash text UNIQUE NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS projects(id text PRIMARY KEY, owner_id text NOT NULL REFERENCES sessions(id), kind text NOT NULL, title text NOT NULL, current_version text, revision int NOT NULL DEFAULT 0, active_run text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS messages(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), role text NOT NULL, content text NOT NULL, run_id text, attachment_ids jsonb NOT NULL DEFAULT '[]', context jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS attachments(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), name text NOT NULL, mime text NOT NULL, size int NOT NULL, hash text NOT NULL, object_key text NOT NULL, status text NOT NULL, normalized jsonb, error text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS runs(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), base_version text, base_revision int NOT NULL, input jsonb NOT NULL, status text NOT NULL, stage text NOT NULL, idem text NOT NULL, claim text, lease_until timestamptz, error text, usage jsonb, result_version text, retry_of text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id,idem));
CREATE TABLE IF NOT EXISTS model_budget(run_id text PRIMARY KEY REFERENCES runs(id), claim text NOT NULL, model text NOT NULL, input_tokens int NOT NULL, max_output_tokens int NOT NULL, reserved_micros bigint NOT NULL CHECK(reserved_micros>=0), input_rate bigint NOT NULL, output_rate bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS agent_model_calls(run_id text REFERENCES runs(id), ordinal int NOT NULL CHECK(ordinal>=1), claim text NOT NULL, model text NOT NULL, input_tokens int NOT NULL, max_output_tokens int NOT NULL, reserved_micros bigint NOT NULL CHECK(reserved_micros>=0), input_rate bigint NOT NULL, output_rate bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run_id,ordinal));
ALTER TABLE agent_model_calls DROP CONSTRAINT IF EXISTS agent_model_calls_ordinal_check;
ALTER TABLE agent_model_calls ADD CONSTRAINT agent_model_calls_ordinal_check CHECK(ordinal>=1);
CREATE TABLE IF NOT EXISTS events(run_id text NOT NULL REFERENCES runs(id), seq int NOT NULL, type text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run_id,seq));
CREATE TABLE IF NOT EXISTS versions(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), parent_id text, run_id text UNIQUE REFERENCES runs(id), object_key text NOT NULL, hash text NOT NULL, checks jsonb NOT NULL, title text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS exports(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), version_id text NOT NULL REFERENCES versions(id), exporter text NOT NULL, status text NOT NULL, claim text, lease_until timestamptz, object_key text, error text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(version_id,exporter));
CREATE TABLE IF NOT EXISTS slide_comments(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), version_id text NOT NULL REFERENCES versions(id), target jsonb NOT NULL, quote text NOT NULL, content text NOT NULL, resolved boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS research_reports(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id), run_id text NOT NULL UNIQUE REFERENCES runs(id), version_id text REFERENCES versions(id), question text NOT NULL, status text NOT NULL, provider text NOT NULL, queries jsonb NOT NULL DEFAULT '[]', sources jsonb NOT NULL DEFAULT '[]', warnings jsonb NOT NULL DEFAULT '[]', stats jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE SEQUENCE IF NOT EXISTS export_request_sequence;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS request_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS revision int NOT NULL DEFAULT 0;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS warnings jsonb NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS project_data(project_id text NOT NULL REFERENCES projects(id), key text NOT NULL, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,key));
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS claim text;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS derived_from text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS context jsonb NOT NULL DEFAULT '{}';
ALTER TABLE versions ADD COLUMN IF NOT EXISTS native_pptx_key text;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS native_preview_keys jsonb;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS native_background_keys jsonb;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS sandbox_bundle_key text;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS sandbox_entry text;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS sandbox_files jsonb;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS preview_token text;
ALTER TABLE versions ADD COLUMN IF NOT EXISTS sandbox_qa_keys jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS versions_preview_token ON versions(preview_token) WHERE preview_token IS NOT NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS expires_at timestamptz;
UPDATE sessions SET expires_at=created_at+interval '30 days' WHERE expires_at IS NULL;
ALTER TABLE sessions ALTER COLUMN expires_at SET DEFAULT (now()+interval '30 days');
ALTER TABLE sessions ALTER COLUMN expires_at SET NOT NULL;
CREATE TABLE IF NOT EXISTS quota_guard(id int PRIMARY KEY);
INSERT INTO quota_guard(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS runs_status ON runs(status,created_at);
CREATE INDEX IF NOT EXISTS research_reports_project ON research_reports(project_id,created_at DESC);
`;
  await tx(async (q) => {
    // API and standalone worker can boot together against the same PostgreSQL.
    // PostgreSQL DDL IF NOT EXISTS alone does not serialize catalog creation races.
    if (pool) await q("SELECT pg_advisory_xact_lock(723024110)");
    for (const statement of migration.split(";").filter((s) => s.trim()))
      await q(statement);
  });
}
export async function event(
  q: typeof query,
  run: string,
  type: string,
  payload: unknown,
) {
  await q("SELECT id FROM runs WHERE id=$1 FOR UPDATE", [run]);
  await q(
    `INSERT INTO events(run_id,seq,type,payload) SELECT $1,coalesce(max(seq),0)+1,$2,$3::jsonb FROM events WHERE run_id=$1`,
    [run, type, JSON.stringify(payload)],
  );
}
export async function closeDb() {
  await pool?.end();
  await embedded?.close();
}
