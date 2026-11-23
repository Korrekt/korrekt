/**
 * The schema version this binary understands (0007). Every replica compares the
 * store's version with this on boot and refuses to serve on a mismatch, so a
 * half-rolled-out deploy stops instead of writing through a schema it does not
 * know.
 *
 * Bump it in the same commit that adds `NNNN-*.sql`.
 */
export const EXPECTED_SCHEMA_VERSION = 12;
