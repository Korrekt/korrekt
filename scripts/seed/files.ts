import { ROOT_FILES } from "./files-root";
import { SOURCE_FILES } from "./files-source";

export const FILES: Record<string, string> = { ...ROOT_FILES, ...SOURCE_FILES };
