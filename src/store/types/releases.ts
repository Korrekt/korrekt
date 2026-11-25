/** Releases and the assets they carry. */

import type { Actor, Versioned } from "./core";

export interface ReleaseAsset {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Relative to the repository's assets directory. */
  path: string;
  downloadCount: number;
  createdAt: number;
}

export interface ReleaseRecord extends Versioned {
  tagName: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  target: string;
  author: Actor;
  createdAt: number;
  publishedAt?: number;
  assets: ReleaseAsset[];
}
