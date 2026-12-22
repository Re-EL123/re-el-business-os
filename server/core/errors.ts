export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown[];

  constructor(status: number, code: string, message: string, details: unknown[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(code: string, message: string, details: unknown[] = []) {
    return new ApiError(400, code, message, details);
  }
  static unauthorized(message = 'Authentication is required.', code = 'UNAUTHORIZED') {
    return new ApiError(401, code, message);
  }
  static forbidden(message = 'You do not have permission to perform this action.', code = 'FORBIDDEN') {
    return new ApiError(403, code, message);
  }
  static notFound(entity = 'Record', code = 'NOT_FOUND') {
    return new ApiError(404, code, `${entity} was not found.`);
  }
  static conflict(message: string, code = 'CONFLICT', details: unknown[] = []) {
    return new ApiError(409, code, message, details);
  }
  static validation(message: string, details: unknown[] = [], code = 'VALIDATION_ERROR') {
    return new ApiError(422, code, message, details);
  }
  static tooMany(message = 'Too many requests. Please try again later.', code = 'RATE_LIMITED') {
    return new ApiError(429, code, message);
  }
  static notConfigured(integration: string, message?: string) {
    return new ApiError(422, `${integration.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_NOT_CONFIGURED`, message ?? `${integration} is not configured.`);
  }
}

const PG_ERROR_MAP: Record<string, { status: number; code: string; message: string }> = {
  '23505': { status: 409, code: 'DUPLICATE_RECORD', message: 'A record with these unique details already exists.' },
  '23503': { status: 409, code: 'INVALID_REFERENCE', message: 'A related record referenced by this request does not exist or is still in use.' },
  '23514': { status: 422, code: 'CONSTRAINT_VIOLATION', message: 'The submitted values violate a business rule.' },
  '23502': { status: 422, code: 'MISSING_REQUIRED_FIELD', message: 'A required field is missing.' },
  '22P02': { status: 400, code: 'INVALID_INPUT_FORMAT', message: 'A value was supplied in an invalid format.' },
  '40001': { status: 409, code: 'CONCURRENT_UPDATE', message: 'The record was changed by another request. Please retry.' },
  '40P01': { status: 409, code: 'DEADLOCK', message: 'The operation conflicted with another request. Please retry.' },
};

export function normaliseError(err: unknown): { status: number; code: string; message: string; details: unknown[] } {
  if (err instanceof ApiError) {
    return { status: err.status, code: err.code, message: err.message, details: err.details };
  }
  const pgErr = err as { code?: string; constraint?: string; detail?: string; message?: string };
  if (pgErr && typeof pgErr.code === 'string' && PG_ERROR_MAP[pgErr.code]) {
    const mapped = PG_ERROR_MAP[pgErr.code];
    return {
      status: mapped.status,
      code: mapped.code,
      message: mapped.message,
      details: pgErr.constraint ? [{ constraint: pgErr.constraint, detail: pgErr.detail ?? null }] : [],
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred. Please try again or contact an administrator.',
    details: [],
  };
}
