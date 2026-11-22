import { expectWire, Reader, Writer } from "../hooks/wire";
import { decodeRepoKey, decodeTimestamp, encodeRepoKey } from "./common";

export type ObjectFormat = "sha1" | "sha256" | "unspecified";

export interface EnrouteRepository {
  key: string;
  defaultBranch: string;
  lastPush?: number;
  objectFormat: ObjectFormat;
}

export interface ListRepositoriesPage {
  repositories: EnrouteRepository[];
  nextPageToken: string;
}

const FORMATS: Record<number, ObjectFormat> = {
  1: "sha1",
  2: "sha256",
};

const FORMAT_CODES: Record<ObjectFormat, number> = {
  unspecified: 0,
  sha1: 1,
  sha256: 2,
};

export function encodeCreateRepositoryRequest(input: {
  key: string;
  defaultBranch?: string;
  objectFormat?: ObjectFormat;
}): Uint8Array {
  const writer = new Writer();
  if (input.defaultBranch) writer.string(1, input.defaultBranch);
  writer.message(2, encodeRepoKey(input.key));
  writer.varint(3, FORMAT_CODES[input.objectFormat ?? "unspecified"]);
  return writer.finish();
}

export function encodeRepoRequest(key: string): Uint8Array {
  return new Writer().message(1, encodeRepoKey(key)).finish();
}

export function encodeListRepositoriesRequest(
  input: {
    limit?: number;
    pageToken?: string;
    prefix?: string;
  } = {},
): Uint8Array {
  return new Writer()
    .varint(1, input.limit ?? 0)
    .string(2, input.pageToken ?? "")
    .string(3, input.prefix ?? "")
    .finish();
}

export function decodeRepository(bytes: Uint8Array): EnrouteRepository {
  const reader = new Reader(bytes);
  const repository: EnrouteRepository = {
    key: "",
    defaultBranch: "",
    objectFormat: "unspecified",
  };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "Repository.repo");
        repository.key = decodeRepoKey(reader.bytes());
        break;
      case 2:
        expectWire(wire, 2, "Repository.default_branch");
        repository.defaultBranch = reader.string();
        break;
      case 3: {
        expectWire(wire, 2, "Repository.last_push");
        const timestamp = decodeTimestamp(reader.bytes());
        if (timestamp !== undefined) repository.lastPush = timestamp;
        break;
      }
      case 4:
        expectWire(wire, 0, "Repository.object_format");
        repository.objectFormat = FORMATS[reader.varint()] ?? "unspecified";
        break;
      default:
        reader.skip(wire);
    }
  }

  return repository;
}

export function decodeCreateRepositoryResponse(bytes: Uint8Array): EnrouteRepository {
  const reader = new Reader(bytes);

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "CreateRepositoryResponse.repository");
      return decodeRepository(reader.bytes());
    }
    reader.skip(wire);
  }

  throw new Error("CreateRepositoryResponse carried no repository");
}

export function decodeGetRepositoryResponse(bytes: Uint8Array): EnrouteRepository {
  return decodeCreateRepositoryResponse(bytes);
}

export function decodeListRepositoriesResponse(bytes: Uint8Array): ListRepositoriesPage {
  const reader = new Reader(bytes);
  const repositories: EnrouteRepository[] = [];
  let nextPageToken = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ListRepositoriesResponse.repositories");
      repositories.push(decodeRepository(reader.bytes()));
    } else if (field === 2) {
      expectWire(wire, 2, "ListRepositoriesResponse.next_page_token");
      nextPageToken = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return { repositories, nextPageToken };
}
