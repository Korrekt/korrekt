# 0108 — A repository has an icon

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [0024](./0024-file-storage.md) (uploads are objects),
  [0061](./0061-avatars.md) (the image we store is the one we made),
  [0005](./0005-authorization.md) (roles are GitHub's), [0038](./0038-audit-fail-closed.md)
  (the record and the mutation are one write), [0059](./0059-visual-system.md) (squares)

## Context

GitLab gives a project a picture of its own, and people use it: two repositories with the
same owner and a similar name are told apart by a mark at a glance, where a monogram and a
slug are not. Korrekt names a repository in four places — the list at `/repositories`, the
head of the repository's own page, the switch in the masthead, and its settings — and every
one of them draws the same glyph or the same generated face.

The image machinery already exists for two other subjects. `avatars` is a global
collection keyed by a string, `/avatars/:login` reads the record and streams the object it
names (0024), and a group's picture is stored under the group's key through the same
`storeAvatar` helper, which decodes the upload and stores a JPEG this process made (0061).

## Decision

- **One collection, three subjects.** A repository's icon is an `avatars` record whose key
  is `owner/name`. The same helper writes it and the same reader serves it; a second image
  store, a second re-encoder and a second cache would be three more places to disagree.
- **The key spans two path segments.** `/avatars/:owner/:repo` is registered beside
  `/avatars/:login` and both hand the same function one key. The slash is a separator, not
  something to percent-encode, so the URL is one a person can read and type.
- **Administration is the repository's own answer.** The upload route asks the API for
  `permissions.admin`, which is what the settings page is already gated on (0005), and
  asks it again on the POST rather than trusting the page that drew the form.
- **Upload and removal are audited as `repo.icon`**, in the same write as the record
  (0038). Removal deletes the record and leaves the object unnamed, exactly as a person's
  removal does (0061); the bytes are collectable, and no row points at a URL that is gone.
- **What is stored is what we made.** The upload is decoded, squared and re-encoded to a
  256×256 JPEG (0061). SVG is refused rather than sanitised, because the image is served
  from our own origin.
- **Every surface draws the icon when a version exists and what it drew before when not.**
  A list row keeps the repository glyph in its 20px slot; the page head has no avatar box
  when there is none; the masthead pill and its switch fall back to the same glyph. Nothing
  reserves space for an image that is not there, so no surface reflows when one is added.
- **The versions arrive with the request.** One read of the collection per request, cached
  against it (`avatarsFor`), decorates the list, the head and the switch. No surface fetches
  `/avatars` per row, and no renderer awaits.

The alternative — an icon field on `RepositoryMeta` holding bytes or a second collection —
would put an image behind a store row, need a migration, and grew a reader that (0024) says
should be an object. Storing an icon on the repository's record would also have made the
projection heavier for a field only a page draws.

## Consequences

- Any replica serves any icon; losing a node loses nothing (0024).
- The API's repository document does not gain an icon field. GitHub has none for a
  repository, so there is no wire field to imitate, and the web decorates its own rows from
  the store it already reads.
- Deleting a repository removes its icon, and deleting a group or an account removes that
  subject's avatar too: `removeAvatar` deletes the record and the object it named, one
  change for all three subjects. A removal asked for by a person still leaves the bytes
  unnamed and collectable, as 0061 says.
- The settings card is the fifth surface this record introduces: it shows the current
  picture, the form that replaces it and the form that removes it, so the state the header
  draws can be changed where the rest of the repository is.
