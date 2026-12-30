import { object, optional, record, safeParse, string, unknown, type InferOutput } from "valibot";

const ErrorBody = object({
  code: string(),
  message: string(),
  details: optional(record(string(), unknown())),
});

export type ValiqlErrorBody = InferOutput<typeof ErrorBody>;

export class ValiqlError extends Error {
  constructor(
    readonly body: ValiqlErrorBody,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(body.message, options);
    this.name = new.target.name;
  }

  get code() {
    return this.body.code;
  }

  get details() {
    return this.body.details;
  }
}

export class InvalidRequestError extends ValiqlError {
  constructor(message = "Invalid request", details?: ValiqlErrorBody["details"], options?: ErrorOptions) {
    super({ code: "INVALID_REQUEST", message, details }, 400, options);
  }
}

export class AuthenticationRequiredError extends ValiqlError {
  constructor(message = "Authentication required", details?: ValiqlErrorBody["details"]) {
    super({ code: "AUTHENTICATION_REQUIRED", message, details }, 401);
  }
}

export class AuthenticationFailedError extends ValiqlError {
  constructor(message = "Authentication failed", details?: ValiqlErrorBody["details"]) {
    super({ code: "AUTHENTICATION_FAILED", message, details }, 401);
  }
}

export class AccessDeniedError extends ValiqlError {
  constructor(message = "Access denied", details?: ValiqlErrorBody["details"]) {
    super({ code: "ACCESS_DENIED", message, details }, 403);
  }
}

export class NotFoundError extends ValiqlError {
  constructor(message = "Not found", details?: ValiqlErrorBody["details"]) {
    super({ code: "NOT_FOUND", message, details }, 404);
  }
}

export class ConflictError extends ValiqlError {
  constructor(message = "Conflict", details?: ValiqlErrorBody["details"]) {
    super({ code: "CONFLICT", message, details }, 409);
  }
}

export class ServerError extends ValiqlError {
  constructor(message = "Internal server error", details?: ValiqlErrorBody["details"], status = 500) {
    super({ code: "INTERNAL_ERROR", message, details }, status);
  }
}

export function readErrorBody(value: unknown): ValiqlErrorBody | undefined {
  const parsed = safeParse(ErrorBody, value);
  return parsed.success ? parsed.output : undefined;
}

export function errorFromResponse(status: number, value: unknown): ValiqlError {
  const body = readErrorBody(value);
  switch (status) {
    case 400:
      if (!body || body.code === "INVALID_REQUEST") return new InvalidRequestError(body?.message, body?.details);
      break;
    case 401:
      if (body?.code === "AUTHENTICATION_FAILED") return new AuthenticationFailedError(body.message, body.details);
      if (!body || body.code === "AUTHENTICATION_REQUIRED") return new AuthenticationRequiredError(body?.message, body?.details);
      break;
    case 403:
      if (!body || body.code === "ACCESS_DENIED") return new AccessDeniedError(body?.message, body?.details);
      break;
    case 404:
      if (!body || body.code === "NOT_FOUND") return new NotFoundError(body?.message, body?.details);
      break;
    case 409:
      if (!body || body.code === "CONFLICT") return new ConflictError(body?.message, body?.details);
      break;
  }
  if (status >= 500 && (!body || body.code === "INTERNAL_ERROR")) {
    return new ServerError(body?.message, body?.details, status);
  }
  return new ValiqlError(body ?? { code: "HTTP_ERROR", message: `HTTP ${status}` }, status);
}
