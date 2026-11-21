# Search

Search covers repositories, issues and pull requests. It understands the
qualifiers you already use.

| Qualifier   | Example                                         |
| ----------- | ----------------------------------------------- |
| `is:`       | `is:open`, `is:closed`, `is:merged`, `is:draft` |
| `label:`    | `label:bug`, `label:"needs review"`             |
| `author:`   | `author:@me`                                    |
| `assignee:` | `assignee:alice`                                |
| `review:`   | `review:approved`, `review:required`            |
| `repo:`     | `repo:owner/name`                               |
| `in:`       | `in:title`, `in:body`, `in:comments`            |
| `sort:`     | `sort:updated-desc`                             |

Free text matches titles and bodies; `in:comments` widens it to the conversation.

## Code

Code search is a scan over paths and file contents with caps, not an index. It
answers "where does this string appear" well enough to be useful and is honest
about not being a code intelligence engine.

## What is indexed

Issues, pull requests, repositories, comments and labels. Private content appears
only in results for people who can read it.
