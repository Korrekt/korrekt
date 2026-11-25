import type { Stage7 } from "./chain";
import { AUDIT_ACTIONS } from "../../store/types";

export function auditRuntime(rt: Stage7) {
  // Every action the recorder knows, so the filter is a list rather than a guess.
  // The filter offers every action the log can hold. Keeping a second list here is how
  // the identity and mirror actions became unfilterable for as long as nobody looked.
  const auditActions: string[] = [...AUDIT_ACTIONS];

  return { auditActions };
}

export type AuditRuntime = ReturnType<typeof auditRuntime>;
