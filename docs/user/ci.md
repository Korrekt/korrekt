# CI

The forge stores results and decides what they mean for a merge. It does not run
build code unless you run its runner, and even then the build runs in a separate
process with a capability that lasts minutes.

## Pipelines

`.korrekt/ci.yml`, read from the commit being tested:

```yaml
jobs:
  test:
    image: oven/bun:1
    steps:
      - bun install --frozen-lockfile
      - bun test
  build:
    image: oven/bun:1
    needs: [test]
    steps:
      - bun build src/index.ts --outfile dist/server.js
    artifacts:
      - dist/server.js
```

Unknown keys are an error, by name, at trigger time — not a silently ignored step.
`needs` is validated for existence and cycles before a run starts. Jobs share no
workspace: a pipeline that needs a file from another job declares an artifact.

`.github/workflows` is not read. A partial Actions implementation would accept your
workflows and fail them at step three.

## Reporting results

Anything may report a check run or a commit status with a token that can write the
repository:

```sh
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -d '{"name":"lint","status":"completed","conclusion":"success","head_sha":"'"$SHA"'"}' \
  https://HOST/api/v3/repos/OWNER/REPO/check-runs
```

A completed run needs a conclusion; a report without a status is refused, because
"completed" is what makes the result final. A required check with **no result
blocks** the merge. Silence is the failure a required check exists to prevent.

## Jobs and capabilities

A job receives a short-lived capability bound to repository, commit, ref, whether
the ref is protected, pipeline and job. What it may do is a per-repository policy:
for example, jobs on `main` may push to `pages`, jobs on any other ref may not.

The policy can only narrow what branch protection already allows: protection is
decided first, and a CI policy never opens a branch to a job that protection refuses.

A CI push goes through the same `pre_receive` and the same branch protection as a
human's. CI is not a policy bypass.

## Identity tokens

Jobs can request an OIDC token with a chosen audience, so Vault, cloud providers
and other services can trust the instance directly rather than holding a secret.
Claims include the repository, ref, `ref_protected`, commit, environment and job
identity. Discovery and keys are published by the instance.

## The runner

```sh
KORREKT_URL=https://HOST KORREKT_RUNNER_TOKEN=… bun run runner
```

The runner leases one job at a time, runs it in a container, reports the result and
asks for the next. Workers hold no state: a machine that dies loses its lease and
the job is retried elsewhere.

A runner token names one repository, so `KORREKT_RUNNER_REPO` is required with it. A
worker that is given neither a token nor a repository serves nothing: it says so once and
stays up, rather than polling a refusal. An opaque personal access token is the one
credential that may discover repositories (`/user/repos`) instead of being told which one
to serve.

## What is not here

- No marketplace of prebuilt actions.
- No matrix expansion; write the jobs you want.
- No caching layer; use your registry or object storage.
- No provenance attestations yet.
