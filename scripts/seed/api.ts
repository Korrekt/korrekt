/** A small REST client for the seeder. It uses the same routes a browser or `gh` would. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly body: string,
  ) {
    super(`${method} ${path} -> ${status}: ${body}`);
    this.name = "ApiError";
  }
}

export interface Api {
  request<T>(path: string, init?: RequestInit): Promise<T>;
}

export function createApi(base: string, token: string): Api {
  return {
    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      const method = init.method ?? "GET";
      const response = await fetch(`${base}/api/v3${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
      });
      const body = await response.text();
      if (!response.ok) throw new ApiError(response.status, method, path, body);
      return (body ? JSON.parse(body) : undefined) as T;
    },
  };
}

/** GitHub's contents path keeps slashes and encodes each segment. */
export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
