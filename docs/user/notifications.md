# Notifications

Notifications are records in the instance. They are always in the app; email is
optional and off until you turn it on.

## What you are told about

- a pull request assigned to you, or where your review is requested
- a reply in a thread you are watching
- a mention
- a check that failed on your pull request

## Watching

You watch what you participate in. Every issue and pull request has a watch
control: watching, participating, or ignoring.

## Where they appear

The bell in the header, the notification page, and the API
(`GET /notifications`). Read state is per person and per thread.

## Email

Turn it on per reason in your settings, not globally. Mail is delivered from a
queue, so a relay that is down delays a message rather than losing it, and a
permanent rejection is not retried.

The address is the one on your account. It is never guessed from your handle.
