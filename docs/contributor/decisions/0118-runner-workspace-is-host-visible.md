# 0118 — A job's workspace is a directory the host can see

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

A runner container reaches the Docker daemon through the mounted socket, and each step is a
container the daemon starts on the host. The job's checkout lived in a directory `mktemp`
made inside the runner, and the step mounted that path by name: the daemon resolved the
path on the host, where nothing of that name existed, and every step saw an empty
workspace (#20).

Sharing the directory fixes what a step sees and breaks what the worker can remove: a step
runs as the user its image names (usually root), so a directory it writes inside the
workspace belongs to that user, and `rm -rf` as uid 10001 stops at it.

## Decision

The workspace is made under `KORREKT_RUNNER_WORKSPACE_ROOT` (default: the system temp
directory). A worker in a container bind-mounts that directory at the same path inside the
container as on the host and sets the variable to it, so the path a step mounts is the
same path in both filesystems.

Removal happens before the job is reported: the contents are deleted as root inside a
container running the job's own image, and the worker then removes the empty directory
with its `rm -rf`. A failure to remove either is written to the job's log and the worker's
log instead of being swallowed.

## Consequences

- A runner container needs one more bind mount and one environment variable; a worker
  running directly on the host needs neither.
- Cleanup needs the job's image, which the job has already pulled.
- `KORREKT_RUNNER_KEEP=1` still keeps the workspace for inspection.
