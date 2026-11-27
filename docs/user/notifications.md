# Notifications

Notifications are records in the instance. They are always in the app; email is
optional and off until you turn it on.

## What you are told about

- a pull request assigned to you, or where your review is requested
- a comment on an issue you opened or are assigned to, or on a pull request you opened,
  were asked to review, or whose thread you commented in — a review that lands counts as
  a comment
- a mention: writing `@someone` in an issue, a pull request, a comment or a review tells
  them, once however many times their name appears
- a check that failed on your pull request
- a pull request on your work changing state, including one that merged

A mention is only a mention in prose. A fenced block or an inline code span is not
searched — pasted diffs and quoted commands are full of `@` — and an email address is not
either. Only a handle this instance knows is told: a typo, or a handle from another forge,
raises nothing, because a notification you cannot open is worse than none. You are never
told about your own.

Mentions are searchable as well (`mentions:@me`), and the two agree: what a search finds
is what a notification says.

A block hides mentions in both directions: blocking somebody (settings or
`PUT /user/blocks/:login`) means their words reach you nowhere, and yours do not reach
them. The block is private — the other person is not told — and it hides; it does not
moderate.

## Watching

**Watch** on a repository is a bookmark, not a mailbox: it lists the repository under
your subscriptions (`GET /user/subscriptions`) and says so on the page, and it changes
nothing about which notifications arrive. Notifications follow participation — the
reasons above. There is no per-thread subscribe or ignore control; the fine control is
per-reason email in your settings.

## Where they appear

The bell in the header, the notification page, and the API
(`GET /notifications`). Read state is per person and per thread.

## Email

Turn it on per reason in your settings, not globally. Mail is delivered from a
queue, so a relay that is down delays a message rather than losing it, and a
permanent rejection is not retried.

The address is the one on your account. It is never guessed from your handle.

## Feeds

Every list of records is also an Atom feed: a repository's
`/feeds/repos/{owner}/{repo}` (issues, pulls and published releases), a person's public
activity at `/feeds/users/{login}`, and — signed in — your timeline and your own activity
at `/feeds/timeline`, `/feeds/current_user`, `/feeds/current_user_public` and
`/feeds/current_user_actor`. `GET /api/v3/feeds` names the URLs this deployment serves.

There is no follow graph, so the timeline is everything in the repositories you can read,
not the people you follow. A commit feed is `git log`; feeds carry issues, pulls and
releases only.
