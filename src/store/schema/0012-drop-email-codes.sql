-- Emailed sign-in and recovery codes are gone (0074): a credential is minted by a
-- device that is already signed in, or by an administrator, and is never sent by mail.
-- The table held hashes only, so there is nothing to carry forward; leaving it would
-- keep a code path's storage alive with nothing able to write it.
DROP TABLE IF EXISTS identity_email_codes;
