import "server-only";

import type { CourierErrorCode } from "@/lib/codes";

/**
 * One error shape for every route handler: a machine code the client switches
 * on, an HTTP status, and a sentence that is safe to show a stranger.
 *
 * `message` is rendered on the faucet page, so it must never contain a key, a
 * secret, or a Horizon stack trace. Raw Horizon detail goes to `detail`, which
 * is logged on the server and dropped from the response.
 */
export class ApiError extends Error {
  readonly code: CourierErrorCode;
  readonly status: number;
  readonly detail?: string;

  constructor(
    code: CourierErrorCode,
    message: string,
    status = 400,
    detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export const notFound = (what = "That link does not lead anywhere.") =>
  new ApiError("not_found", what, 404);

export const badRequest = (message: string) =>
  new ApiError("bad_request", message, 400);
