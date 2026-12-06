# Private object maintenance

The database and object store have no distributed transaction. A failed upload-to-commit sequence can leave unpublished bytes. The maintenance command applies a conservative orphan policy rather than deleting whole prefixes.

## Operator commands

```powershell
npm run storage:gc
npm run storage:gc -- --apply
```

The first command is a dry run. Only the explicit --apply command deletes objects. Run against the same deployment configuration and credentials as the application. With embedded PGlite, stop the application first: a separate maintenance process must not concurrently open its disk database. Actual PostgreSQL supports separate processes, but concurrent production acceptance has not passed yet.

## Policy

- Retain objects newer than 24 hours. Consider no more than 1,000 recognized old objects per invocation.
- Only recognize the exact immutable UUID key shapes emitted for versions, original attachments, extracted PNG assets and PPTX export attempts. Unknown namespaces remain untouched.
- Before deleting, hold the owning project and attachment/export row locks, and re-check database references. Retain projects with an active generation or any uploaded/processing attachment or queued/running export.
- Retain references from versions, original attachment rows, normalized image metadata, completed exports, and conflict-candidate events. Conflict candidates are intentionally retained, not silently discarded as orphans.
- Delete individual objects only. No recursive directory/bucket removal, no session/project deletion, no release of model budget reservations.
- Repeated application is idempotent. A DB failure after physical deletion is safe for a truly unreferenced object; random immutable keys must never be reused.

Local tests exercise dry run, stale/fresh/unknown paths, original and derived attachment references, version/export references, conflict candidates, active lanes and repeated application. S3 list/delete support is implemented but has not been accepted against a real production service. These are not claims of retention-policy compliance, account deletion, automated scheduling, or a fully bounded bucket scan; the deletion candidate count is bounded while enumeration can traverse retained objects.

## Temporary DSH session directories

This object collector does not enumerate or delete DSH runtime sessions. The workflow removes only its own temporary task directory after official SDK close confirms child exit, on success/failure/cancellation. It validates the resolved parent/target and rejects symlink/junction redirection. Committed object-store artifacts and DB records are unaffected. Process crashes, failed deletion or unconfirmed termination can retain private files under DATA_DIR/dsh-runs. Do not delete these while any owning worker may be alive; stop workers, verify resolved paths and review leftovers using the deployment's access-controlled operational procedure. No historical sweeping or secure-erasure claim is made.
