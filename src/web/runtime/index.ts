import type { Hono } from "hono";

import { coreRuntime } from "./core";
import { apiRuntime } from "./api";
import { renderRuntime } from "./render";
import { readingRuntime } from "./reading";
import { sessionRuntime } from "./session";
import { avatarRuntime } from "./avatar";
import { dashboardRuntime } from "./dashboard";
import { auditRuntime } from "./audit";
import { groupsRuntime } from "./groups";
import { profileRuntime } from "./profile";
import { recordsRuntime } from "./records";
import { runsRuntime } from "./runs";
import { settingsRuntime } from "./settings";
import { treeRuntime } from "./tree";
import { treeRouteRuntime } from "./tree-route";
import { editorRuntime } from "./editor";
import { editorSaveRuntime } from "./editor-save";
import { deleteFileRuntime } from "./delete-file";
import { uploadRuntime } from "./upload";
import { commitsRuntime } from "./commits";
import { refsRuntime } from "./refs";
import { refWritesRuntime } from "./ref-writes";
import { issuePaneRuntime } from "./issue-pane";
import { merge } from "./merge";
import type { WebRuntime } from "./chain";
import type { WebDeps } from "./types";

/** The one shared closure every registrar is handed, built once per app. */
export function createRuntime(deps: WebDeps, web: Hono): WebRuntime {
  const stage1 = coreRuntime(deps, web);
  const stage2 = merge(stage1, apiRuntime(stage1));
  const stage3 = merge(stage2, renderRuntime(stage2));
  const stage4 = merge(stage3, readingRuntime(stage3));
  const stage5 = merge(stage4, sessionRuntime(stage4));
  const stage6 = merge(stage5, avatarRuntime(stage5));
  const stage7 = merge(stage6, dashboardRuntime(stage6));
  const stage8 = merge(stage7, auditRuntime(stage7));
  const stage9 = merge(stage8, groupsRuntime(stage8));
  const stage10 = merge(stage9, profileRuntime(stage9));
  const stage11 = merge(stage10, recordsRuntime(stage10));
  const stage12 = merge(stage11, runsRuntime(stage11));
  const stage13 = merge(stage12, settingsRuntime(stage12));
  const stage14 = merge(stage13, treeRuntime(stage13));
  const stage15 = merge(stage14, treeRouteRuntime(stage14));
  const stage16 = merge(stage15, editorRuntime(stage15));
  const stage17 = merge(stage16, editorSaveRuntime(stage16));
  const stage18 = merge(stage17, deleteFileRuntime(stage17));
  const stage19 = merge(stage18, uploadRuntime(stage18));
  const stage20 = merge(stage19, commitsRuntime(stage19));
  const stage21 = merge(stage20, refsRuntime(stage20));
  const stage22 = merge(stage21, refWritesRuntime(stage21));
  const stage23 = merge(stage22, issuePaneRuntime(stage22));
  return stage23;
}
