import { fixture } from "./fixtures";

/**
 * Makes the fake client serve one tree. The resolvers only ask for paths and for the
 * opening text of at most one blob, so an object id per path is fidelity enough.
 */
export function serveTree(
  context: Awaited<ReturnType<typeof fixture>>,
  blobs: Record<string, string>,
): void {
  const ids = new Map<string, string>();
  const contents = new Map<string, string>();
  Object.entries(blobs).forEach(([path, text], index) => {
    const objectId = (index + 1).toString(16).padStart(40, "0");
    ids.set(path, objectId);
    contents.set(objectId, text);
  });

  const enroute = context.deps.enroute as unknown as {
    listTree: (key: string, objectId: string) => Promise<unknown>;
    getObject: (key: string, objectId: string) => Promise<unknown>;
  };
  enroute.listTree = async () => ({
    entries: [...ids].map(([path, objectId]) => ({ path, kind: "blob" as const, objectId })),
    truncated: false,
  });
  enroute.getObject = async (_key: string, objectId: string) => {
    const text = contents.get(objectId);
    if (text === undefined) throw new Error(`unexpected object ${objectId}`);
    const data = new TextEncoder().encode(text);
    return { header: { kind: "blob" as const, size: data.length }, data };
  };
}

export const MIT_TEXT = [
  "MIT License",
  "",
  "Copyright (c) 2026 Acme",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy",
  'of this software and associated documentation files (the "Software"), to deal',
  "in the Software without restriction, including without limitation the rights",
  "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
  "copies of the Software, and to permit persons to whom the Software is",
  "furnished to do so, subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all",
  "copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.',
].join("\n");
