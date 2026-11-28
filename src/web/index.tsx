import { Hono } from "hono";

import { createRuntime } from "./runtime/index";
import type { WebDeps } from "./runtime/types";
import { registerMiddleware } from "./middleware/index";
import { registerHome } from "./routes/home";
import { registerStars } from "./routes/stars";
import { registerHomeLive } from "./routes/home-live";
import { registerRadarHome } from "./routes/home-radar";
import { registerLogin } from "./routes/login";
import { registerLoginCredentials } from "./routes/login-credentials";
import { registerLoginDevice } from "./routes/login-device";
import { registerLogout } from "./routes/logout";
import { registerSettingsProfile } from "./routes/settings-profile";
import { registerSettingsAvatar } from "./routes/settings-avatar";
import { registerSettingsAppearance } from "./routes/settings-appearance";
import { registerSettingsAccount } from "./routes/settings-account";
import { registerSettingsSocial } from "./routes/settings-social";
import { registerSettingsSessions } from "./routes/settings-sessions";
import { registerSettingsEmails } from "./routes/settings-emails";
import { registerSettingsNotifications } from "./routes/settings-notifications";
import { registerSettingsTokens } from "./routes/settings-tokens";
import { registerSettingsSecurity } from "./routes/settings-security";
import { registerAssets } from "./routes/assets";
import { registerCreate } from "./routes/create";
import { registerSearch } from "./routes/search";
import { registerDiscover } from "./routes/discover";
import { registerCrossIssues } from "./routes/cross-issues";
import { registerBoard } from "./routes/board";
import { registerAdmin } from "./routes/admin";
import { registerAdminIdentity } from "./routes/admin-identity";
import { registerAdminRevocations } from "./routes/admin-revocations";
import { registerGroups } from "./routes/groups";
import { registerGroupsIssues } from "./routes/groups-issues";
import { registerGroupsTeams } from "./routes/groups-teams";
import { registerGroupsTeamWrites } from "./routes/groups-team-writes";
import { registerGroupsSettings } from "./routes/groups-settings";
import { registerGroupsHooks } from "./routes/groups-hooks";
import { registerGroupsAudit } from "./routes/groups-audit";
import { registerProfiles } from "./routes/profiles";
import { registerRepoIssues } from "./routes/repo-issues";
import { registerRepoLive } from "./live";
import { registerRepoIssuesNew } from "./routes/repo-issues-new";
import { registerRepoIssueActions } from "./routes/repo-issue-actions";
import { registerRepoIssueAttachments } from "./routes/repo-issue-attachments";
import { registerRepoLabels } from "./routes/repo-labels";
import { registerRepoPulls } from "./routes/repo-pulls";
import { registerRepoPullsNew } from "./routes/repo-pulls-new";
import { registerRepoRuns } from "./routes/repo-runs";
import { registerRepoProjects } from "./routes/repo-projects";
import { registerRepoPullWrites } from "./routes/repo-pull-writes";
import { registerRepoSettingsAccess } from "./routes/repo-settings-access";
import { registerRepoSettingsSection } from "./routes/repo-settings-section";
import { registerRepoApprovals } from "./routes/repo-approvals";
import { registerRepoSettingsWrite } from "./routes/repo-settings-write";
import { registerRepoSettingsIcon } from "./routes/repo-settings-icon";
import { registerRepoReleases } from "./routes/repo-releases";
import { registerRepoHome } from "./routes/repo-home";
import { registerRepoFiles } from "./routes/repo-files";
import { registerRepoHooks } from "./routes/repo-hooks";
import { registerRepoCommits } from "./routes/repo-commits";
import { registerRepoRefs } from "./routes/repo-refs";
import { registerFallbacks } from "./routes/fallbacks";

export type { WebDeps } from "./runtime/types";

/**
 * The web surface, assembled from modules that each register one region of it.
 *
 * The order below is the order the routes were declared in: Hono matches in
 * registration order, and `/:login` and `/:owner/:repo/...` are only reached
 * after every more specific route above them has been given its chance.
 */
export function createWeb(deps: WebDeps): Hono {
  const web = new Hono();
  const rt = createRuntime(deps, web);
  registerMiddleware(web, rt);
  registerHome(web, rt);
  // `/stars` is one segment, so it must be declared before `/:login` claims it.
  registerStars(web, rt);
  registerRadarHome(web, rt);
  registerHomeLive(web, rt);
  registerLogin(web, rt);
  registerLoginCredentials(web, rt);
  registerLoginDevice(web, rt);
  registerLogout(web, rt);
  registerSettingsProfile(web, rt);
  registerSettingsAvatar(web, rt);
  registerSettingsAppearance(web, rt);
  registerSettingsAccount(web, rt);
  registerSettingsSocial(web, rt);
  registerSettingsSessions(web, rt);
  registerSettingsEmails(web, rt);
  registerSettingsNotifications(web, rt);
  registerSettingsTokens(web, rt);
  registerSettingsSecurity(web, rt);
  registerAssets(web, rt);
  registerCreate(web, rt);
  registerSearch(web, rt);
  registerDiscover(web, rt);
  registerCrossIssues(web, rt);
  registerBoard(web, rt);
  registerAdmin(web, rt);
  registerAdminIdentity(web, rt);
  registerAdminRevocations(web, rt);
  registerGroups(web, rt);
  registerGroupsIssues(web, rt);
  registerGroupsTeams(web, rt);
  registerGroupsTeamWrites(web, rt);
  registerGroupsSettings(web, rt);
  registerGroupsHooks(web, rt);
  registerGroupsAudit(web, rt);
  registerProfiles(web, rt);
  registerRepoIssues(web, rt);
  registerRepoLive(web, rt);
  registerRepoIssuesNew(web, rt);
  registerRepoIssueActions(web, rt);
  registerRepoIssueAttachments(web, rt);
  registerRepoLabels(web, rt);
  registerRepoPulls(web, rt);
  registerRepoPullsNew(web, rt);
  registerRepoRuns(web, rt);
  registerRepoProjects(web, rt);
  registerRepoPullWrites(web, rt);
  registerRepoSettingsAccess(web, rt);
  registerRepoSettingsSection(web, rt);
  registerRepoApprovals(web, rt);
  registerRepoSettingsWrite(web, rt);
  registerRepoSettingsIcon(web, rt);
  registerRepoReleases(web, rt);
  registerRepoHome(web, rt);
  registerRepoFiles(web, rt);
  registerRepoHooks(web, rt);
  registerRepoCommits(web, rt);
  registerRepoRefs(web, rt);
  registerFallbacks(web, rt);
  return web;
}
