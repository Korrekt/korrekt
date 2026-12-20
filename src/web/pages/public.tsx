import { Icon } from "../icons";
import { PageHeader } from "./page-layout";

/**
 * The footer is the one place a person looks for the things that are not part of the
 * product: what this instance is, and where to complain about it. Centred and quiet, in
 * the shape GitHub uses, because a footer that looks like navigation is a footer people
 * click by mistake.
 */
export function SiteFooter(props: { docsUrl?: string; contactUrl?: string }) {
  const links: Array<{ label: string; href: string; external?: boolean }> = [
    { label: "Terms", href: "/terms" },
    { label: "Security", href: "/security" },
    { label: "Status", href: "/status" },
    {
      label: "Docs",
      href: props.docsUrl ?? "/docs",
    },
    {
      label: "Contact",
      href: props.contactUrl ?? "https://github.com/Korrekt/korrekt/issues",
      external: true,
    },
  ];

  return (
    <footer class="foot">
      <nav class="foot__inner" aria-label="Site">
        <a class="footer-brand" href="https://gitkorrekt.com" rel="noreferrer">
          Korrekt
        </a>
        {links.map((link) => (
          <a href={link.href} {...(link.external ? { rel: "noreferrer" } : {})}>
            {link.label}
          </a>
        ))}
      </nav>
    </footer>
  );
}

/** What an operator is obliged to publish, said plainly and kept short. */
export function TermsPage() {
  return (
    <>
      <PageHeader title="Terms" description="What running this instance means, in plain words." />
      <div class="markdown-body prose-page">
        <p>
          Korrekt is free software, provided as it is. There is no warranty, and no promise that a
          repository, an issue or a build survives anything. Keep your own backups: the operations
          runbook describes how.
        </p>
        <p>
          The person who runs this instance decides who may read what, and may remove content or
          accounts. That operator's terms apply to this instance; this page only describes the
          software.
        </p>
        <p>
          Content you create stays yours. The software claims no licence over it, and the data stays
          on the operator's own storage.
        </p>
      </div>
    </>
  );
}

/** How to report a vulnerability, and what is in scope. */
export function SecurityPage(props: { contactUrl: string }) {
  return (
    <>
      <PageHeader
        title="Security"
        description="How to report a problem, and what Korrekt does about it."
      />
      <div class="markdown-body prose-page">
        <p>
          Report a vulnerability privately rather than in a public issue —{" "}
          <a href={props.contactUrl}>this is where reports go</a>. Include the version, the request
          that reproduces it, and what you expected instead.
        </p>
        <p>In scope, because these are the paths that decide who may do what:</p>
        <ul>
          <li>Hook signature verification and the authorization decision it feeds.</li>
          <li>Token minting, session cookies and the revocation list.</li>
          <li>Access evaluation for repositories, teams and groups.</li>
          <li>Rendered user content: markdown, avatars, and uploaded files.</li>
        </ul>
        <p>
          Out of scope: a Git implementation of our own (there is none — Git is served by a
          separate storage component), and anything that requires an already-compromised host.
        </p>
      </div>
    </>
  );
}

/**
 * A public status page. It answers the two questions a visitor has — is the app up, can
 * it reach the Git storage — and nothing else: no versions, no counts, no internals.
 */
export function StatusPage(props: { ready: boolean; gitReady: boolean; detail: string | null }) {
  const row = (label: string, ok: boolean, note?: string | null) => (
    <li class="list__row">
      <span class={`state ${ok ? "state--open" : "state--fail"} state__icon`} aria-hidden="true">
        <Icon name={ok ? "open" : "x"} size={20} />
      </span>
      <div class="list__main">
        <div class="list__title">{label}</div>
        <div class="list__meta">
          <span>{ok ? "Operational" : "Degraded"}</span>
          {note ? <span class="mono">{note}</span> : null}
        </div>
      </div>
    </li>
  );

  return (
    <>
      <PageHeader
        title="Status"
        description="Whether this instance can serve pages and reach the Git storage."
      />
      <section class="card">
        <ul class="list">
          {row("Web application", true)}
          {row("Git storage", props.gitReady, props.detail)}
        </ul>
      </section>
      <p class="muted row-gap">
        {props.ready
          ? "Everything this instance depends on answers."
          : "Something this instance depends on is not answering; an operator should look at /readyz."}
      </p>
    </>
  );
}
