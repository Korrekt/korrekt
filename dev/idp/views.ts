import type { MockIdentity } from "./identities";

export const html = (title: string, body: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>
       <style>
         body { font: 16px/1.5 ui-monospace, monospace; margin: 3rem auto; max-width: 34rem; }
         fieldset { border: 1px solid #ccc; margin-bottom: 1rem; }
         label { display: block; margin: .35rem 0; }
         button { font: inherit; padding: .4rem 1rem; }
         code { background: #f2f2f2; padding: 0 .25rem; }
       </style>
       <h1>${title}</h1>${body}`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

export function identityForm(identities: MockIdentity[], params: URLSearchParams): Response {
  const rows = identities
    .map(
      (identity) => `<label>
          <input type="radio" name="login" value="${identity.login}"
            ${identity.login === "octocat" ? "checked" : ""}>
          <strong>${identity.login}</strong> — ${identity.name ?? ""}
          <span>groups: <code>${identity.groups.join(" ") || "(none)"}</code></span>
        </label>`,
    )
    .join("");

  const hidden = [...params.entries()]
    .filter(([key]) => key !== "login" && key !== "groups")
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${key}" value="${value.replace(/"/g, "&quot;")}">`,
    )
    .join("");

  return html(
    "Sign in",
    `<form method="post" action="/authorize">
         ${hidden}
         <fieldset><legend>Choose an identity</legend>${rows}</fieldset>
         <label>Groups override <input name="groups" placeholder="korrekt:acme:read, ..."></label>
         <button type="submit">Continue</button>
       </form>`,
  );
}

export function redirectWith(
  redirectUri: string,
  params: Record<string, string | undefined>,
): Response {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return Response.redirect(url.toString(), 302);
}
