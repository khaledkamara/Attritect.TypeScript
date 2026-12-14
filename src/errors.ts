/** Base class of the engine's errors (C#: CrudException). The HTTP layer maps each to a status code. */
export abstract class CrudError extends Error {
  abstract readonly status: number;
}

/** 400: one or more field errors (C#: CrudValidationException). */
export class CrudValidationError extends CrudError {
  readonly status = 400;
  readonly errors: Record<string, string[]>;
  constructor(errors: Record<string, string[]>);
  constructor(field: string, message: string);
  constructor(a: Record<string, string[]> | string, b?: string) {
    super("One or more validation errors occurred.");
    this.errors = typeof a === "string" ? { [a]: [b ?? ""] } : a;
  }
}

/** 404 (C#: CrudNotFoundException). Rows outside the caller's tenant or row scope are also "not found". */
export class CrudNotFoundError extends CrudError {
  readonly status = 404;
  constructor(readonly page: string, readonly id: unknown) {
    super(`'${page}' with id '${String(id)}' was not found.`);
  }
}

/** 403 (C#: CrudForbiddenException). */
export class CrudForbiddenError extends CrudError {
  readonly status = 403;
}

/** 409 (C#: CrudConflictException). */
export class CrudConflictError extends CrudError {
  readonly status = 409;
}

/** A page model breaks a rule at startup. The C# library reports these at build time with Roslyn analyzers. */
export class PageDefinitionError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
  }
}
