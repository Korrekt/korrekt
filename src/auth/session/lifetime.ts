/** The two lifetimes a session obeys (0003): the idle window and the absolute ceiling. */

const MAX_AGE = 8 * 60 * 60;
/**
 * The ceiling from first sign-in. A sliding window must still end, or a stolen cookie is
 * valid for as long as its thief keeps using it. Thirty days matches the access-token
 * default and the revocation records the store already writes.
 */
export const ABSOLUTE_MAX_AGE = 30 * 86_400;
export const TAG_BYTES = 16;

/**
 * The two lifetimes an administrator can set (0003). `idleSeconds` is how long a
 * browser may sit unused — it is the cookie's `exp` and its `Max-Age`; `absoluteSeconds`
 * is the ceiling from first sign-in that renewal cannot pass. The decision's defaults
 * are seven days and thirty days; a caller that does not pass a policy keeps the
 * historic eight-hour window, and the identity service supplies the configured values.
 */
export interface SessionLifetime {
  idleSeconds: number;
  absoluteSeconds: number;
}

const BUILT_IN_LIFETIME: SessionLifetime = {
  idleSeconds: MAX_AGE,
  absoluteSeconds: ABSOLUTE_MAX_AGE,
};

export function saneLifetime(value: SessionLifetime | undefined): SessionLifetime {
  if (!value) return BUILT_IN_LIFETIME;
  const idle =
    Number.isFinite(value.idleSeconds) && value.idleSeconds > 0
      ? Math.floor(value.idleSeconds)
      : BUILT_IN_LIFETIME.idleSeconds;
  const absolute =
    Number.isFinite(value.absoluteSeconds) && value.absoluteSeconds >= idle
      ? Math.floor(value.absoluteSeconds)
      : Math.max(idle, BUILT_IN_LIFETIME.absoluteSeconds);
  return { idleSeconds: idle, absoluteSeconds: absolute };
}
