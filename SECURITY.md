# Security policy

Report a vulnerability privately rather than in a public issue:
[open a private advisory](https://github.com/Korrekt/korrekt/security/advisories/new).
Include the version, the request that reproduces it, and what you expected instead.
Every instance serves the same page at `/security`.

## In scope

These are the paths that decide who may do what:

- Hook signature verification and the authorization decision it feeds.
- Token minting, session cookies and the revocation list.
- Access evaluation for repositories, teams and groups.
- Rendered user content: markdown, avatars, and uploaded files.

## Out of scope

- A Git implementation of our own. There is none: Git is served by a separate storage
  component.
- Anything that requires an already-compromised host.

## Versions

Korrekt is under development, and the image tag is the unit: a fix ships as a new tag, and
nothing is backported to an older one. Report against the newest tag you can reproduce on.
