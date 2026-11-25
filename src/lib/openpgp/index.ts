/**
 * OpenPGP packets, just enough for git's `gpgsig`: a public key and a signature over the
 * commit text (0003 keeps identity hand-rolled, and 0086 keeps verification dependency-free).
 *
 * Only what a signed commit uses is decoded — public key packets, public subkeys and v4
 * signature packets over binary data with RSA or Ed25519 — because that is what `git commit
 * -S` produces against a modern key. Everything else (secret keys, key signatures over user
 * ids, compressed or one-pass signatures, v3 packets) is skipped rather than guessed at: a
 * packet this does not understand simply contributes no candidate key, and a signature over
 * it fails closed.
 */

export { dearmor } from "./armor";
export { parseOpenPgpPublicKeys } from "./keys";
export { OpenPgpError, type OpenPgpKey, type SignatureVerdict } from "./types";
export { verifyOpenPgpSignature } from "./verify";
