# 0086 — A signature is verified against the keys people registered

- **Status:** Accepted
- **Date:** 2026-12-02

## Context

Forgejo shows a **Verified** badge beside a commit when its signature checks out against a
key someone uploaded, and Korrekt showed nothing: `verification` was hard-coded to
`{verified: false, reason: "unsigned"}` on every commit, which was false for a signed one.

The substrate makes this harder than it looks. Enroute's `ListCommits` carries no signature
field — git keeps the `gpgsig` header inside the commit object — so a verdict costs one
`GetObject` read, and the cryptography has to happen here: there is no OpenPGP library in
the dependency set, and adding one for a badge would be the largest dependency in the
project.

## Decision

**Verify in this codebase, against the bytes as they arrived, using `crypto.subtle`.**

- `src/lib/openpgp.ts` reads the packets a signed commit uses: v4 public key and subkey
  packets, and v4 signature packets over binary data with RSA (PKCS#1 v1.5) or Ed25519.
  `src/lib/sshsig.ts` reads OpenSSH signatures (`git -c gpg.format=ssh`), which is what a
  modern key does without GnuPG installed. Both are validated against **real signatures**
  produced by `gpg` and `ssh-keygen`, committed under `tests/fixtures/signatures/`, in the
  same spirit as the Enroute hook test vector: a verifier checked against its own output
  proves only that it is self-consistent.
- `splitCommitObject` produces the payload git signed — the object minus the `gpgsig`
  header, with git's one-space line folding removed — and never a re-encoded copy.
- A key is a record on an account: `GpgKeyRecord` holds the armored block, `SshSigningKeyRecord`
  holds the key line. `id` names the login and the fingerprint, so the same key cannot be
  registered twice, and both collections are read strongly: a removed key must stop
  verifying on the next read, not on the next snapshot.
- **A verdict names the key and the account.** "Verified" with no signer is a claim about a
  person that nothing supports, so the verdict carries the key id and the login the key
  belongs to, and GraphQL's `signature.signer` is that account. An SSH signature also has
  to name a registered key: the signer's own key travels inside the signature, so the
  blob only says which key to look for, never that it is trusted.
- REST is GitHub's shape: `POST /user/gpg_keys` with `armored_public_key`, `POST
/user/ssh_signing_keys` with `key` and `title`, the reads and deletes, and the public
  `/users/{login}/…` lists — plus `verification: {verified, reason, signature, payload}`
  on a commit. Reasons are GitHub's spellings: `unsigned`, `valid`, `unknown_key`,
  `invalid`, `unknown_signature_type`, `gpgverify_unavailable`. A commit object that cannot
  be read answers `gpgverify_unavailable`, never `unsigned`.
- **No verdict cache.** A verdict is a function of the object and the current key set, so
  caching it would need invalidation on every key change for a saving of one small object
  read per commit. Instead the key set is parsed **once per request** and reused for every
  commit in a page, and verification is one hash and one signature check per commit.
- The web tier draws a badge on the commit page and in the history — **Verified** naming the
  signer, **Unverified** for a signature that did not check out, and nothing at all for an
  unsigned commit, which is most of them.
- `/settings/keys` is where a person registers both kinds of key. It holds no private key:
  signing happens on the person's machine, and this page only records the public half.

## Consequences

- No migration: the two key collections are new kinds in the store's generic records table.
- Verification is fail-closed in the only direction that matters: an unreadable object, an
  unparsed key and an unknown algorithm all answer "not verified", and none of them can
  answer `valid`.
- Algorithms outside RSA and Ed25519 (ECDSA, DSA, v3 packets, SHA-1-only keys) are not
  decoded. Such a key registers, contributes no candidate, and its commits stay unverified
  rather than being guessed at.
- The badge is a claim about a key, not about authorship: a verified commit proves the
  signer held that private key, not that they wrote the change, and nothing in the review
  path depends on it yet.
- Pushing over SSH is still absent (no SSH transport), so an SSH key registered here signs
  and cannot push.
