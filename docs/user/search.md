# Search

Search covers repositories, issues and pull requests. It understands the
qualifiers you already use.

| Qualifier              | Example                                         |
| ---------------------- | ----------------------------------------------- |
| `is:`                  | `is:open`, `is:closed`, `is:merged`, `is:draft` |
| `label:`               | `label:bug`, `label:"needs review"`             |
| `author:`              | `author:@me`                                    |
| `assignee:`            | `assignee:alice`                                |
| `mentions:`            | `mentions:@me`                                  |
| `review-requested:`    | `review-requested:@me`                          |
| `reviewed-by:`         | `reviewed-by:alice`                             |
| `repo:`                | `repo:owner/name`                               |
| `org:`, `user:`        | `org:acme`, `user:octocat`                      |
| `milestone:`, `topic:` | `milestone:v1`, `topic:infra`                   |
| `type:`                | `type:pr`, `type:issue`                         |
| `in:`                  | `in:title`, `in:body`, `in:comments`            |
| `sort:`                | `sort:updated-desc`                             |

There is no `review:` qualifier — GitHub's `review:approved`/`review:required` grammar is
not implemented; the two review questions this instance answers are who was asked
(`review-requested:`) and who reviewed (`reviewed-by:`).

Free text matches titles and bodies; `in:comments` widens it to the conversation.

## Code

Code search is a scan over paths and file contents with caps, not an index. It
answers "where does this string appear" well enough to be useful and is honest
about not being a code intelligence engine.

## What is indexed

Issues, pull requests, repositories, comments and labels. Private content appears
only in results for people who can read it.
