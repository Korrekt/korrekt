import type {
  AdminGroups,
  AdminOverview,
  AdminRepository,
  AdminRevocation,
  AdminUsers,
} from "./admin-types";
import { AdminDirectories } from "./admin-directories";
import { AdminMetrics } from "./admin-metrics";
import { PageHeader } from "./page-layout";

export function AdminPage(props: {
  overview: AdminOverview;
  users?: AdminUsers;
  groups?: AdminGroups;
  repositories?: AdminRepository[];
  revocations?: AdminRevocation[];
  /** What the last on-demand pass did, when the request carried its counts. */
  maintenance?: {
    runs: number;
    jobs: number;
    artifacts: number;
    notifications: number;
    requeued: number;
    failed: number;
  };
}) {
  return (
    <div class="settings wide">
      <PageHeader
        title="Admin"
        description="What this installation is doing, how much disk it is using, and who can reach it."
        actions={
          <div class="cluster">
            <a class="btn" href="/admin/diagnostics">
              Diagnostics
            </a>
            <a class="btn" href="/admin/identity">
              Identity
            </a>
            <a class="btn" href="/admin/audit">
              Audit log
            </a>
          </div>
        }
      />
      <AdminMetrics overview={props.overview} maintenance={props.maintenance} />
      <AdminDirectories
        users={props.users}
        groups={props.groups}
        repositories={props.repositories}
        revocations={props.revocations}
      />
    </div>
  );
}
