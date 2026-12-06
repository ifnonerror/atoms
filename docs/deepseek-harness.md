# DeepSeek Harness integration

## Runtime, not a renamed API wrapper

Official upstream: https://github.com/deepseek-ai/deepseek-harness
Documentation: https://deepseek-harness.github.io/deepseek-harness/

Pinned SDK: `@deepseek-ai/dsh-sdk-client@0.2.2-rc.5`. The SDK starts its
same-version DSH subprocess over stdio JSON-RPC. DSH is developer-preview
software, not a production-audited sandbox. Pinning is deliberate; do not silently
upgrade its protocol or claim the upstream sandbox secures public execution.

```text
Browser workbench
  -> API: anonymous ownership, attachments, persisted task
  -> DB worker: claim + heartbeat + base version
      -> prepare authorized current artifact / user request / attachment context
      -> official DeepSeekHarness (sdk-minimal, fresh task home)
          -> localhost credential broker -> DeepSeek Messages streaming API
          <- model uses workspace file/install/build tools
          -> each command runs in a temporary Docker sandbox
          <- model calls workspace_submit after producing a real entry/PPTX
      -> host runs browser interaction QA or PPTX/rendering QA
      <- screenshot + concrete failures -> DSH repair turn
      -> private object + lease/revision-fenced immutable version commit
  -> isolated browser preview / source / history / editable PPTX export
```

The product tools are application capabilities, not a replacement agent loop.
The model can operate only inside its per-task workspace. Dependency installation
is a separate explicit-package tool, not arbitrary shell or package scripts. This
remains a browser-side application/presentation builder, not unrestricted full-stack
hosting.

## Boundaries

- Stock shell, file, MCP-resource and retry plugins are disabled. Web/PPT
  workspaces expose `workspace_list/read/write/run/submit`; web workspaces also
  expose controlled `workspace_install/build`.
  image offloading, compaction and automatic LLM retry plugins are disabled.
  Session-log upload and package-inventory contributions are disabled; the model
  still receives the task context it needs. Image Files endpoints are denied and
  DSH uses bounded inline image fallback (tested with a real PNG fixture).
- A fresh subprocess environment is allowlisted. It has a disposable broker token,
  not the real provider key, DB URL, S3 credentials or parser token. HOME/USERPROFILE
  point at the private task directory. Agent commands additionally run in Docker
  with no network, read-only root, task-only bind mount and resource limits. The
  DSH process itself still needs host/container deployment hardening.
- The broker binds loopback, accepts only authenticated POST `/v1/messages`, locks
  model/output/stream settings and serializes calls. It imposes no model-call
  count cap; cancellation, dispatch fencing and a 30-minute task timeout remain.
  It forwards to an operator-configured endpoint, not a model-provided URL.
- Each actual model dispatch obtains a lease-fenced, atomic ledger row before the
  request. Optional monetary caps sum both historical and DSH reservations. In
  explicitly disabled mode, zero means not estimated, not free.
- Uncertain upstream outcomes close the broker for further calls; there is no
  automatic transport replay. Known artifact errors are feedback, not transport retries.
- The task deadline is 30 minutes. Shutdown/abort closes the DSH process and broker.
  The host still revalidates and revision-fences version commit. Old versions survive failure.
- Generated JavaScript is never executed in the API or worker process. Host QA
  executes it in headless Chromium; preview keeps its
  separate-origin opaque iframe and bounded projectData bridge.
- Private `.data/dsh-runs` contains temporary model context/session/artifact data.
  Never publish it or reuse a task directory across tenants. After confirmed DSH
  process exit, the host removes that task directory on success, failure and
  cancellation, including setup failures before child launch. Cleanup validates the
  resolved direct-child path and rejects redirected directories. If termination
  cannot be confirmed, cleanup fails, or the host is abruptly killed, files may
  remain: operators must stop the owning workers and inspect those leftovers.
  Historical runs are not scanned or automatically deleted. Committed versions,
  attachments, project data and billing ledgers follow separate retention rules.
  Filesystem removal is not secure erasure or provider-side deletion.
- `FORMA_SANDBOX_MODE=process` is a development mode and shares the host OS identity.
  `docker` mode isolates commands but is not a microVM or hostile-multitenant
  certification. See [agent sandbox architecture](agent-sandbox-architecture.md).

## Verification scope

Automated tests exercise the official subprocess against non-AI streaming fixtures:
invalid JavaScript -> real tool error -> second model request -> corrected submission;
only the single allowed tool is advertised; DATA_DIR outside the checkout works;
worker web generation/two edits and slides/attachment/theme/PPTX preserve contracts.
Broker tests cover credential/endpoint/model denial, calls beyond the former six-call cap, upstream failure
without replay and pre-abort. Ledger tests cover concurrent duplicates, ordinal gaps,
expired claims, cross-engine replay and shared monetary caps.

These are not proof of arbitrary generated-app behavior, Office visuals, an independent
public visitor or production-grade containment. Real-provider evidence is recorded
separately; fixture tests are not called real AI generation.

Dependency overrides patch compatible `undici@8.12.2`, `fflate@0.8.3` and
`@modelcontextprotocol/client@2.3.0` advisories. The selected profile does not enable
MCP or Office execution. A clean npm audit is not a security certification or a test
of those unused capabilities.

### Linux native loader

The Linux child sets `NARB_DISABLE_NATIVE_CACHE=1`: upstream native bindings load
from the installed read-only dependency tree, not a copied binary under `/tmp`.
This supports noexec temporary storage without granting executable temp mounts.
The setting is host-owned, not model-controlled. Windows keeps upstream default
cache behavior. Runtime verification must include the actual DSH subprocess;
a successful TypeScript/Vite image build alone does not prove native startup.
