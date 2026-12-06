# Private attachment parser

Production uses an authenticated HTTP adapter instead of parsing inside the credential-bearing API/worker. Startup requires PARSER_URL (trusted service origin only) and PARSER_TOKEN (random secret, at least32 characters). There is no automatic local fallback on service/network/authentication/schema failure. Local development without PARSER_URL uses the bounded worker-thread adapter.

## Deploy

1. Set actual PostgreSQL/S3/model configuration and separate HTTPS application/preview origins in .env. Never commit this file. Generate a random PARSER_TOKEN with a secret manager. Set VITE_PREVIEW_ORIGIN before building.
2. `docker compose up --build -d` starts app and parser. Place an HTTPS reverse proxy in front of the loopback app/preview ports; expose only the appropriate listener per hostname. External PostgreSQL/S3 remain required. The parser has no published port and receives **no app env_file**.
3. Keep all parser hardening settings: UID1000, read-only rootfs, temporary64MB /tmp, capability drop ALL, no-new-privileges,1GB memory/swap ceiling,1 CPU and64 PIDs. The internal-only parser network blocks external routing in the tested Docker environment. Do not attach parser to the app's public-egress network or mount app secrets/data into it.
4. The app and parser share a private network. This is **not** total network isolation: parser can reach other members of that network, including the app. HTTP authentication restricts parser requests; it does not protect against a fully compromised parser returning malicious output. The app validates strict response fields, source/image hashes, PNG dimensions and image references before persistence. Native-library exploits and host/container-kernel vulnerabilities are not ruled out.

The service refuses model/database/object-store variables at startup. Its parsing workers receive only a small runtime environment allowlist, not the parser bearer token. The token authenticates internal calls; it is not a model or database credential. Do not expose parser over public HTTP.

## Limits and failures

-10MB input,10s body-receive deadline,30s parser worker timeout and35s client timeout;16MB response cap.
- Worker V8 heap512MB for PDF /192MB otherwise, plus the container-wide memory/CPU/PID limits. V8 heap limits alone do not cap native memory.
- One active request per parser instance; busy requests return429. Attachment processing records a visible failure rather than silently pretending success. The service is intentionally not a durable distributed parse queue.
- Response schema rejects unknown fields (including private object keys), excessive collections and invalid provenance. Hash validation detects transport/implementation mismatch, **not semantic correctness**.
- Supported formats remain PNG/JPEG/WebP/TXT/MD/PDF/DOCX/PPTX. PDF is text extraction, not OCR/visual rendering. Office extraction does not preserve original layout, charts or animations.

## Reproduce local acceptance

Build the image first, using the actual preview origin for deployment. A placeholder is acceptable only for local build/test evidence:

```powershell
docker build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim --build-arg VITE_PREVIEW_ORIGIN=https://preview.example.invalid -t forma-local-verification:latest .
npm run verify:parser-container
docker run --rm -e NODE_ENV=test forma-local-verification:latest npm test
```

The opt-in verifier creates random task-owned container/network names and removes only those resources in finally. It uses no paid model calls, production credentials or public port bindings. If the host is forcibly terminated, inspect and remove only resources carrying the generated exact verification names. PARSER_VERIFY_IMAGE optionally chooses an existing image.

Verified2026-12-05: actual hardened parser container ran as UID1000, CapEff0 and NoNewPrivs1; app-root write refused, tmpfs write allowed, no business credential variables present, external TCP connection refused/timed out, and no ports published. A peer on the internal network parsed actual MD/PNG/DOCX/PPTX over authenticated HTTP and received422 for a corrupt PNG. These observations verify this local container profile, not a production launch or security certification. All69 tests also passed in the Linux/non-root image; process tests additionally cover real JPEG/WebP/PDF/TXT parsing, auth, busy-lane release, startup credential rejection and malformed/redirected/forged responses.
