import "server-only";

import { ApiError } from "./errors";
import { ConfigError } from "./config";

/**
 * Every route handler funnels through here, so no handler can accidentally
 * return a Horizon stack trace, a secret key or a 500 with an HTML body.
 */

export function ok(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, {
    status: 200,
    ...init,
    headers: { "cache-control": "no-store", ...(init?.headers ?? {}) },
  });
}

export function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    if (err.detail) console.error("[courier]", err.code, err.detail);
    return Response.json(
      { error: err.code, message: err.message },
      { status: err.status, headers: { "cache-control": "no-store" } },
    );
  }

  if (err instanceof ConfigError) {
    // A missing env var on the server, not the caller's problem to decode.
    console.error("[courier] config", err.message);
    return Response.json(
      {
        error: "server_misconfigured",
        message:
          "Courier is not configured on this deployment. Nothing was charged.",
      },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  console.error("[courier] unhandled", err);
  return Response.json(
    {
      error: "network",
      message: "Something went wrong on our side. Nothing was moved.",
    },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}

/** Reads a JSON body without throwing an unhandled SyntaxError on garbage. */
export async function body<T>(req: Request): Promise<Partial<T>> {
  try {
    const value = await req.json();
    return (value ?? {}) as Partial<T>;
  } catch {
    return {};
  }
}
