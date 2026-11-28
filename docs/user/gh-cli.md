# GitHub CLI compatibility

Korrekt presents itself as GitHub Enterprise Server. For any host that is not
`github.com`, `*.ghe.com` or `github.localhost`, `gh` derives `/api/v3` and
`/api/graphql` and assumes `https://`.

## Signing in

```sh
gh auth login --hostname HOST
```

This uses the OAuth device flow: `gh` asks for a code, you approve it in the
browser, and it receives a token. For GHES hosts, `gh` reads
`GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` — **not** `GH_TOKEN`.

```sh
export GH_ENTERPRISE_TOKEN=$(gh auth token --hostname HOST)
```

## What works

- `gh auth`, `gh repo clone`, `gh repo view`, `gh repo list`, `gh repo create`
- `gh api` for REST, including `--paginate` and `--jq`
- `gh pr list`, `view`, `create`, `checkout`, `diff`, `review`, `merge`
- `gh issue list`, `view`, `create`, `close`, `comment`
- `gh release`, `gh label`, `gh workflow`-shaped reads of check runs and statuses
- GraphQL queries `gh` composes for pull requests and issues, including
  `suggestedActors`, `mergeStateStatus` and `viewerPermission`

## What does not

| Command                               | Why                                                           |
| ------------------------------------- | ------------------------------------------------------------- |
| `gh repo fork`                        | there are no forks; contribute through a proposal branch      |
| `gh codespace *`                      | not a surface we implement                                    |
| `gh repo sync`                        | mirrors exist, but `gh repo sync` expects a fork relationship |
| `gh cache *`, `gh run *` beyond reads | Actions is not the pipeline format here                       |
| anything GitLab-shaped                | there is no `/api/v4`                                         |

## Merging

Only squash merging is available, and the repository says so. `gh pr merge --merge`
and `--rebase` are refused with GitHub's own "merging is not allowed on this
repository" error; `--squash` works.

`gh pr merge` still consults the branch protection the way `gh` always does, and
the server re-checks every condition regardless of what the client believes.

## Reviewing

`gh pr review --approve` records an approval. Where a person is eligible for more
than one requirement, the approval is attached to one of them, and the API reports
which. The merge box explains what is still missing; `gh` itself can only show
what GitHub's fields carry, which is the floor count and whether code-owner
approval is required.

## The VS Code pull request extension

The GitHub Pull Requests extension for VS Code reads review conversations over
GraphQL, so review threads are answered there: `reviewThreads` on a pull, and
`resolveReviewThread`, `unresolveReviewThread`, `addPullRequestReviewThread` and
`addPullRequestReviewThreadReply`. Resolving a thread through GraphQL is the same
audited write the REST route makes, so a thread resolved in the editor and one
resolved through the API cannot disagree.

Two fields are present but not answered: `isOutdated` is always `false` and a
comment's `diffHunk` is empty. Deciding either needs the diff the comment was
written against, and Korrekt stores the anchor — the path and line as written —
rather than the diff.

## Capturing behaviour

The subset grows by capturing what `gh` actually sends:

```sh
GH_DEBUG=api gh pr view 1 --hostname HOST
```

The captured query is added to the test suite, so a command that worked once does
not silently stop working.
