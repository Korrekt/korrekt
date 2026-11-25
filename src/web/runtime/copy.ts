/**
 * What a reader can act on, in the words the status supports.
 *
 * "Not found" is a claim about the world, and it is false whenever the API refused
 * (401/403 — D31 is explicit that a credential-less request is challenged, not told the
 * repository is missing) or never answered (502). 500 is the other 5xx: Korrekt did get
 * an answer and could not understand it. None of the 5xx copy may suggest the repository
 * does not exist, because none of them knows.
 */
export function errorCopy(input: { status: number; message?: string; permission?: string }): {
  status: number;
  message: string;
} {
  const detail = input.message?.trim();

  switch (input.status) {
    case 401:
      return {
        status: 401,
        message:
          "Your session is no longer accepted, so this page cannot be shown. Sign in " +
          "again to continue.",
      };
    case 403: {
      const permission = input.permission
        ? ` This needs the "${input.permission}" permission.`
        : "";
      return {
        status: 403,
        message: `Your account does not have permission to do that.${permission}${
          detail ? ` ${detail}` : ""
        }`,
      };
    }
    case 429:
      return {
        status: 429,
        message:
          "This address has spent its request budget for the hour, so the page could " +
          "not be read. Nothing was changed, and the page is not missing — wait for the " +
          "budget to reset and try again.",
      };
    case 502:
      return {
        status: 502,
        message:
          "The forge could not be reached, so nothing could be checked. The address may " +
          "well be right — the Git backend behind it did not answer. This is often " +
          "temporary; try again in a moment.",
      };
    case 500:
      return {
        status: 500,
        message:
          "The forge answered, but the answer could not be read. Nothing was changed by " +
          "this request. Try again, and tell an operator if it keeps happening.",
      };
    default:
      return { status: input.status, message: detail || "Not found." };
  }
}
