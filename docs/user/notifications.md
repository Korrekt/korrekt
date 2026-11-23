# Notifications

Notifications are records in the instance. They are always in the app; email is
optional and off until you turn it on.

## What you are told about

- a pull request assigned to you, or where your review is requested
- a comment on an issue or pull request you opened or are assigned to
- a check that failed on your pull request
- a pull request on your work changing state, including one that merged

Writing `@someone` does not notify them: a mention is searchable (`mentions:@me`) but it
does not raise a notification of its own.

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
