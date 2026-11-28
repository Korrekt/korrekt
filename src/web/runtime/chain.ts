import type { CoreRuntime } from "./core";
import type { ApiRuntime } from "./api";
import type { RenderRuntime } from "./render";
import type { ReadingRuntime } from "./reading";
import type { SessionRuntime } from "./session";
import type { AvatarRuntime } from "./avatar";
import type { DashboardRuntime } from "./dashboard";
import type { AuditRuntime } from "./audit";
import type { GroupsRuntime } from "./groups";
import type { ProfileRuntime } from "./profile";
import type { RecordsRuntime } from "./records";
import type { RunsRuntime } from "./runs";
import type { SettingsRuntime } from "./settings";
import type { TreeRuntime } from "./tree";
import type { TreeRouteRuntime } from "./tree-route";
import type { EditorRuntime } from "./editor";
import type { EditorSaveRuntime } from "./editor-save";
import type { DeleteFileRuntime } from "./delete-file";
import type { UploadRuntime } from "./upload";
import type { CommitsRuntime } from "./commits";
import type { RefsRuntime } from "./refs";
import type { RefWritesRuntime } from "./ref-writes";
import type { IssuePaneRuntime } from "./issue-pane";

/**
 * The runtime, one stage at a time.
 *
 * Each stage is the previous one plus one module, and a module may only use what an
 * earlier stage installed — that is why the order is a topological sort of the
 * reference graph rather than the order the statements were written in.
 */
export type Stage1 = CoreRuntime;
export type Stage2 = Stage1 & ApiRuntime;
export type Stage3 = Stage2 & RenderRuntime;
export type Stage4 = Stage3 & ReadingRuntime;
export type Stage5 = Stage4 & SessionRuntime;
export type Stage6 = Stage5 & AvatarRuntime;
export type Stage7 = Stage6 & DashboardRuntime;
export type Stage8 = Stage7 & AuditRuntime;
export type Stage9 = Stage8 & GroupsRuntime;
export type Stage10 = Stage9 & ProfileRuntime;
export type Stage11 = Stage10 & RecordsRuntime;
export type Stage12 = Stage11 & RunsRuntime;
export type Stage13 = Stage12 & SettingsRuntime;
export type Stage14 = Stage13 & TreeRuntime;
export type Stage15 = Stage14 & TreeRouteRuntime;
export type Stage16 = Stage15 & EditorRuntime;
export type Stage17 = Stage16 & EditorSaveRuntime;
export type Stage18 = Stage17 & DeleteFileRuntime;
export type Stage19 = Stage18 & UploadRuntime;
export type Stage20 = Stage19 & CommitsRuntime;
export type Stage21 = Stage20 & RefsRuntime;
export type Stage22 = Stage21 & RefWritesRuntime;

export type Stage23 = Stage22 & IssuePaneRuntime;
export type WebRuntime = Stage23;
