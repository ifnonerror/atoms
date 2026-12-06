# Infrastructure verification

These checks are opt-in, local acceptance evidence. They do not provision a public deployment or use a live model.

## PostgreSQL across independent Node processes

Requires Node 24, installed dependencies and an explicitly authorized **test** PostgreSQL account with CREATE DATABASE permission. Never supply production credentials just to run this check.

```powershell
$env:POSTGRES_VERIFY_ADMIN_URL='<authorized-test-postgresql-connection-string>'
npm run verify:postgres
Remove-Item Env:POSTGRES_VERIFY_ADMIN_URL
```

The command creates its own random `forma_verify_<uuid>` database, uses a temporary filesystem object store, then terminates remaining connections to **that database only** and drops it. Existing application tables are not modified. It does not change Docker settings, create model keys or make paid model requests. The supplied account must authorize database creation and cleanup. Cleanup is attempted in finally; if the whole host is killed, a test database may require manual removal.

Application operations execute in independent child processes, not one shared in-memory lock:

1. Simultaneous migration of a fresh database.
2. One-project admission race: one accepted task and one user message.
3. Concurrent identical idempotency replay: the same task, without another message.
4. Cross-project global outstanding-task cap.
5. Atomic deployment-wide monetary reservation cap and refusal to replay a reservation from a fresh process.
6. Two actual workers and two queued projects: global concurrency=1 permits one provider request and one immutable version commit.
7. SIGKILL of a dispatched worker: concurrent recovery emits one interruption, clears the project lane, preserves the uncertain cost reservation, rejects the stale claim's commit and does not automatically replay generation.

Verified on PostgreSQL 17: 7 checks passed. The provider is a held local HTTP fixture implementing token counting and Messages. It returns explicitly non-AI code. The database is real PostgreSQL; object bytes stay local. This does not prove S3, real billing, all deadlock schedules, database restart recovery, public multi-tab behavior or live generation quality.

## Container image

Dockerfile defaults to the official Node 24 Debian slim base. If Docker Hub is unavailable, an explicit official mirror can be selected without changing Docker daemon settings:

```powershell
docker build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim --build-arg VITE_PREVIEW_ORIGIN=https://preview.example.invalid -t forma-local-verification:latest .
docker run --rm -e NODE_ENV=test forma-local-verification:latest npm test
```

The example preview host is a non-routable **build-test placeholder**. Rebuild using the actual HTTPS preview origin before deployment. No model or production credentials belong in build args. The local image built successfully and its Linux/non-root runtime passed all 65 tests, without skipped tests. A separate runtime check confirmed UID1000 and writable /app/.data. This is not a production launch, a live S3 pass or a public HTTPS acceptance test.

## Hardened private parser

See [parser deployment and acceptance](parser-isolation.md). `npm run verify:parser-container` creates a random private Docker network and read-only non-root parser container, inspects its actual limits and process privileges, checks credential absence/rootfs and tmpfs writes/external egress, and sends real file parsing requests from a peer container. It removes only those task-created resources. The rebuilt Linux image passes69 tests. This supersedes the earlier65-test image result; neither result proves live AI, public deployment or Office visual quality.

## PostgreSQL service restart

`npm run verify:postgres-restart` requires Docker and the selected PostgreSQL test image (default official ECR PostgreSQL17). It provisions a randomly named test container on an explicitly selected loopback port, its own disposable database volume and a dedicated temporary filesystem object directory. It does **not** stop/restart the existing application database or any pre-existing container. Cleanup removes only its created container/volume and exact temporary directory. Optional POSTGRES_VERIFY_IMAGE selects a trusted preinstalled image.

The check starts the actual API plus workers, creates an anonymous project and business data, seeds an explicitly non-AI immutable slide version and produces a real pinned PPTX export. It then stops/starts PostgreSQL while leaving that same API process alive, verifies failed data access during outage, and checks owner access, project revision/current version, stored artifact, business JSON and byte-identical export after recovery.

Verified2026-12-05: both stages passed (.data/postgres-restart.log). The initial actual outage exposed an unhandled pg.Pool idle-client error that killed the API. src/db.ts now handles idle-pool error events with a sanitized error code and permits fresh connections, without replaying uncertain queries/transactions; connection establishment is bounded at3 seconds. The regression check fails if the API exits, so restarting the app is not used to mask this issue. This proves local real PostgreSQL service recovery with local object bytes, not cloud failover or live AI.

## Real S3-compatible service

`npm run verify:s3` requires SEAWEED_VERIFY_BIN to be an explicitly selected **absolute path to a trusted SeaweedFS binary**. No executable is automatically downloaded by the script. It launches mini mode bound to127.0.0.1, random ports, fresh random S3 credentials, a random bucket and a dedicated temporary directory. Admin UI/WebDAV/IAM/extra catalogs and anonymous telemetry are disabled. It terminates only processes it started and removes only its exact allocated directory. It does not use or modify any existing S3 bucket.

```powershell
$env:SEAWEED_VERIFY_BIN='<absolute-path-to-trusted-weed-executable>'
npm run verify:s3
Remove-Item Env:SEAWEED_VERIFY_BIN
```

Verified2026-12-05 with SeaweedFS4.56, commit604d3910123912cf3e0e4208b0bd38f117373fa7, Windowsamd64. The binary archive came from the official seaweedfs/seaweedfs release4.56. Archive SHA256 b794397c569fbfc8395db88473a48cc8d28442d2f59156455f4d33159fba2fd1 matched the published GitHub release asset digest. Downloaded tools stay under ignored .data/tools and are not part of the repository or production image.

Three stages passed (.data/s3-service.log):

1. Actual application S3 adapter put/get,501 paginated keys plus round-trip object, delete/missing-object behavior; incorrect credentials and unauthenticated object reads denied.
2. Actual API/worker upload/parse of a PNG, model-transport fixture, immutable slide-version commit, pinned editable-PPTX export and authenticated downloads all backed by real S3.
3. Real SeaweedFS process restart over the same test data; stored object, current project version and byte-identical PPTX remain available to the same running app.

This is a real S3-compatible implementation, **not a hand-written protocol stub**. The model provider remains an explicit local non-AI HTTP fixture, and application metadata uses PGlite in this check. These results do not prove AWS/cloud S3 semantics, PostgreSQL+S3 together under all failures, production TLS/IAM, real AI, Office visual fidelity or a public deployment.

### Combined PostgreSQL + S3 rerun

The S3 script now optionally accepts S3_VERIFY_POSTGRES_ADMIN_URL, an explicitly authorized **test** PostgreSQL account with CREATE DATABASE permission. It creates a random forma_s3_verify_<uuid> database, runs the actual application metadata operations there, closes the app, terminates connections only to that named database and drops it in finally. Without that opt-in it retains PGlite mode. It does not run against existing app tables. As with other test provisioning, a forced host termination can require cleanup of the exact generated database.

A second full run with real PostgreSQL17 plus SeaweedFS4.56 passed all three stages, including actual upload/attachment parsing, immutable version commit, exported PPTX download and byte-identical recovery after S3 service restart (.data/s3-postgres-combined.log). The earlier statement that only separate PostgreSQL/S3 paths had been checked is now superseded for this local combined path. This still uses a non-AI provider, local HTTP and a development parser adapter, not the deployed production TLS/private-parser topology or all possible distributed failure schedules.

After the idle-pool fix, all7 existing PostgreSQL multi-process checks passed again; the latest src/tests also passed all69 tests in the existing Linux/non-root image mounted read-only (.data/docker-storage-current-source-tests.log). This is a current-source Linux rerun, not a newly built release image.
