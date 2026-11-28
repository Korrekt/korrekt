/** Labels and milestones the demo repository carries. */

export interface SeedLabel {
  name: string;
  color: string;
  description: string;
}

export const LABELS: SeedLabel[] = [
  { name: "bug", color: "d73a4a", description: "Something is not working" },
  { name: "documentation", color: "0075ca", description: "Improvements or additions to docs" },
  { name: "enhancement", color: "2ea44f", description: "New feature or request" },
  { name: "hooks", color: "8b7d3b", description: "Hook delivery and verification" },
  { name: "performance", color: "fb8c00", description: "Latency, throughput and volume" },
  { name: "protocol", color: "6f42c1", description: "Git wire protocol and object format" },
  { name: "security", color: "b60205", description: "Access, signatures and secrets" },
  { name: "storage", color: "1d76db", description: "Objects, refs and the store" },
  { name: "Area::Hooks", color: "0e7490", description: "Files under src/hooks" },
  { name: "Area::Storage", color: "2563eb", description: "Files under src/store" },
  { name: "Risk::High", color: "c4001c", description: "Touches a security boundary" },
  { name: "Risk::Medium", color: "b45309", description: "Needs review from the owning team" },
  { name: "Risk::Low", color: "15803d", description: "Low blast radius" },
  { name: "good first issue", color: "7057ff", description: "A small, self-contained change" },
  { name: "help wanted", color: "008672", description: "Extra attention is needed" },
];

export interface SeedMilestone {
  title: string;
  description: string;
  dueOn: string;
}

export const MILESTONES: SeedMilestone[] = [
  { title: "v0.4.1", description: "The pinned deployment", dueOn: "2026-11-15T00:00:00Z" },
  {
    title: "v0.5.0",
    description: "The object-store probe and metrics",
    dueOn: "2026-12-15T00:00:00Z",
  },
  {
    title: "v0.6.0",
    description: "Proposal lifecycle and the refs UI",
    dueOn: "2027-01-15T00:00:00Z",
  },
];
