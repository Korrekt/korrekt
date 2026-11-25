import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { log } from "../../lib/logger";
import { UpstreamAnswer } from "../runtime/types";

export function registerFallbacks(web: Hono, rt: WebRuntime): void {
  const { viewer, renderError, fail } = rt;
  web.notFound(async (c) => {
    const login = await viewer(c);
    return fail(c, 404, "Not found.", {
      title: "Not found",
      viewer: login ? { login } : null,
    });
  });

  web.onError(async (error, c) => {
    const login = await viewer(c);
    if (error instanceof UpstreamAnswer) {
      // A 5xx is an outage, not a bug in this route: the API was asked and could not
      // answer. It is still the operator's business, so it is still logged.
      log.error("the API could not answer", { status: error.status, error });
      return fail(c, error.status, error.message, {
        title: "Unavailable",
        viewer: login ? { login } : null,
      });
    }
    log.error("unhandled web error", { error });
    return renderError(
      c,
      500,
      "Something went wrong on this page. Nothing was changed by this request; try " +
        "again, and tell an operator if it keeps happening.",
      { title: "Server error", viewer: login ? { login } : null },
    );
  });
}
