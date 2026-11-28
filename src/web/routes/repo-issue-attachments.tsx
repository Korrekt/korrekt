import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";

/**
 * Files on an issue or on a comment, through the console (0095, 0099).
 *
 * Every call goes to the API, because that is where access and the size limit live. The
 * download is proxied rather than linked: bytes are streamed through the app and never
 * presigned (0024), so the session cookie is the credential the whole way.
 */
export function registerRepoIssueAttachments(web: Hono, rt: WebRuntime): void {
  const { apiCall, viewer, backTo, fail } = rt;

  web.post("/:owner/:repo/issues/:number/attachments", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const file = form.file;
    if (!(file instanceof File) || file.size === 0) {
      return fail(c, 422, "Choose a file to attach.", { title: "Issues", viewer: null });
    }

    // The body is the file's own bytes, not a form: the API streams it to a temporary
    // file and measures what arrived, because a declared length proves nothing (0095).
    const response = await apiCall(
      c,
      `/repos/${key}/issues/${number}/attachments?name=${encodeURIComponent(file.name)}`,
      {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      },
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That file was not attached.", {
        title: "Issues",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.get("/:owner/:repo/issues/:number/attachments/:id", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const response = await apiCall(
      c,
      `/repos/${key}/issues/${c.req.param("number")}/attachments/${c.req.param("id")}`,
    );
    if (!response.ok) return c.newResponse(response.body, response.status as never);
    return c.newResponse(response.body, 200, {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "content-disposition": response.headers.get("content-disposition") ?? "attachment",
    });
  });

  // A file on a comment is the same upload with a different owner (0099). The reply form
  // posts the comment first and then its files, so a failed upload never loses the words.
  web.post("/:owner/:repo/issues/comments/:comment/attachments", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const comment = c.req.param("comment");
    const form = await c.req.parseBody();
    const file = form.file;
    if (!(file instanceof File) || file.size === 0) {
      return fail(c, 422, "Choose a file to attach.", { title: "Issues", viewer: null });
    }
    const response = await apiCall(
      c,
      `/repos/${key}/issues/comments/${comment}/attachments?name=${encodeURIComponent(file.name)}`,
      {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      },
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That file was not attached.", {
        title: "Issues",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/issues`, form.return_to ?? form.next), 303);
  });

  web.get("/:owner/:repo/issues/comments/:comment/attachments/:id", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const response = await apiCall(
      c,
      `/repos/${key}/issues/comments/${c.req.param("comment")}/attachments/${c.req.param("id")}`,
    );
    if (!response.ok) return c.newResponse(response.body, response.status as never);
    return c.newResponse(response.body, 200, {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "content-disposition": response.headers.get("content-disposition") ?? "attachment",
    });
  });

  web.post("/:owner/:repo/issues/comments/:comment/attachments/:id/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    await apiCall(
      c,
      `/repos/${key}/issues/comments/${c.req.param("comment")}/attachments/${c.req.param("id")}`,
      { method: "DELETE" },
    );
    return c.redirect(backTo(c, `/${key}/issues`, form.return_to ?? form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/attachments/:id/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/issues/${number}/attachments/${c.req.param("id")}`, {
      method: "DELETE",
    });
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });
}
