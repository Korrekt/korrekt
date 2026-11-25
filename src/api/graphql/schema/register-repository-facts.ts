import { type GraphQLSchema } from "graphql";

import { nodeId } from "../../v3/helpers";
import { cursorOf, field, offsetOf, type GraphQLContext } from "./core";
import { releaseObject, type RepoObject } from "./objects/repository";
import { repositoryLanguages, repositoryLicense } from "./repo-facts";

export function registerRepositoryFacts(schema: GraphQLSchema): void {
  field(schema, "Repository", "repositoryTopics").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const topics =
      (await (context as GraphQLContext).deps.store.repositories.get(repo.key))?.topics ?? [];
    return {
      // `gh --json repositoryTopics` asks for `nodes { topic { name } }`, not a bare name.
      nodes: topics.map((name) => ({
        __typename: "RepositoryTopic",
        topic: { __typename: "Topic", id: nodeId("Topic", name), name },
      })),
      totalCount: topics.length,
    };
  };

  field(schema, "Repository", "primaryLanguage").resolve = async (source, _args, context) => {
    const languages = await repositoryLanguages(context as GraphQLContext, source as RepoObject);
    const primary = languages[0];
    return primary ? { __typename: "Language", name: primary.name, color: primary.color } : null;
  };

  field(schema, "Repository", "languages").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const languages = await repositoryLanguages(context as GraphQLContext, source as RepoObject);
    const first = Math.min(100, Math.max(1, args.first ?? 100));
    const offset = offsetOf(args.after);
    const page = languages.slice(offset, offset + first);

    return {
      edges: page.map((language, index) => ({
        cursor: cursorOf(offset + index),
        // Files, not bytes: see the note on `repositoryLanguages`.
        size: language.files,
        node: { __typename: "Language", name: language.name, color: language.color },
      })),
      nodes: page.map((language) => ({
        __typename: "Language",
        name: language.name,
        color: language.color,
      })),
      totalCount: languages.length,
      totalSize: languages.reduce((sum, language) => sum + language.files, 0),
      pageInfo: {
        hasNextPage: languages.length > offset + first,
        hasPreviousPage: offset > 0,
        endCursor: page.length > 0 ? cursorOf(offset + page.length - 1) : null,
        startCursor: page.length > 0 ? cursorOf(offset) : null,
      },
    };
  };

  field(schema, "Repository", "licenseInfo").resolve = async (source, _args, context) => {
    const license = await repositoryLicense(context as GraphQLContext, source as RepoObject);
    if (!license) return null;
    return { __typename: "License", ...license };
  };

  field(schema, "Repository", "release").resolve = async (
    source,
    args: { tagName: string },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const releases = await ctx.deps.store.repo(repo.key).releases.list();
    const release = releases.find((candidate) => candidate.tagName === args.tagName);
    if (!release) return null;
    const latestTag = releases
      .filter((candidate) => !candidate.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0]?.tagName;
    return releaseObject(ctx, repo, release, release.tagName === latestTag);
  };

  field(schema, "Repository", "releases").resolve = async (
    source,
    args: {
      first?: number | null;
      after?: string | null;
      orderBy?: { field: string; direction: string } | null;
    },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const releases = [...(await ctx.deps.store.repo(repo.key).releases.list())];
    const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
    const field = args.orderBy?.field ?? "CREATED_AT";
    releases.sort((left, right) =>
      field === "NAME"
        ? direction * left.name.localeCompare(right.name)
        : direction * (left.createdAt - right.createdAt),
    );

    const first = Math.min(100, Math.max(1, args.first ?? 30));
    const offset = offsetOf(args.after);
    // "Latest" is the newest published release, which is what a client shows as current;
    // a draft is not published, so it can never be it.
    const latestTag = releases
      .filter((release) => !release.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0]?.tagName;
    const nodes = releases
      .slice(offset, offset + first)
      .map((release) => releaseObject(ctx, repo, release, release.tagName === latestTag));
    return {
      nodes,
      totalCount: releases.length,
      pageInfo: {
        hasNextPage: offset + first < releases.length,
        hasPreviousPage: offset > 0,
        endCursor: nodes.length === first ? String(offset + first) : null,
        startCursor: offset > 0 ? String(offset) : null,
      },
    };
  };

  field(schema, "Repository", "latestRelease").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    // A draft is unpublished; answering with one would put a tag nobody can see at the top
    // of `gh repo view`. Newest first by creation, which is the order the release list uses.
    const latest = (await ctx.deps.store.repo(repo.key).releases.list())
      .filter((release) => !release.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    if (!latest) return null;
    return releaseObject(ctx, repo, latest, true);
  };
}
