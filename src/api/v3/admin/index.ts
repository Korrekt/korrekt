import type { Hono } from "hono";

import { accessOf, isAdmin, type ApiDeps, type ApiEnv } from "../helpers";
import { registerAdminOverview } from "./overview";
import { registerAdminRecords } from "./records";
import { registerAdminStatus } from "./status";
import { registerAdminUsers } from "./users";

export { queryFrom } from "./audit-query";

export function registerAdminRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.use("/admin/*", async (c, next) => {
    if (!isAdmin(await accessOf(c))) {
      return c.json({ message: "Not Found" }, 404);
    }
    await next();
  });

  registerAdminStatus(api, deps);
  registerAdminOverview(api, deps);
  registerAdminUsers(api, deps);
  registerAdminRecords(api, deps);
}
