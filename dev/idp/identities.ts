export interface MockIdentity {
  sub: string;
  login: string;
  name?: string;
  email?: string;
  /** `false` is a case the relying party must handle, so the mock can produce it. */
  emailVerified?: boolean;
  groups: string[];
}

export const DEFAULT_IDENTITIES: MockIdentity[] = [
  {
    sub: "user-octocat",
    login: "octocat",
    name: "Octo Cat",
    email: "octocat@example.com",
    emailVerified: true,
    groups: ["korrekt:admin", "korrekt:acme:write"],
  },
  {
    sub: "user-dana",
    login: "dana",
    name: "Dana Scully",
    email: "dana@example.com",
    emailVerified: true,
    groups: ["korrekt:acme:read"],
  },
  {
    sub: "user-nogroups",
    login: "nobody",
    name: "No Groups",
    email: "nobody@example.com",
    emailVerified: true,
    // The IdP that sends no groups at all: the case D36 exists for.
    groups: [],
  },
  {
    sub: "user-unverified",
    login: "unverified",
    name: "Unverified Email",
    email: "unverified@example.com",
    emailVerified: false,
    groups: [],
  },
];
