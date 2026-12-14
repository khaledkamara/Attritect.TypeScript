/**
 * Page events (C#: CrudPageEvents<TModel> and the Listing/Creating/Updating/... event classes).
 * "Before" events can stop the operation: cancel(reason) or addError(field, message).
 */
import type { CrudAction } from "./enums.js";
import type { PageQuery, PagedResult } from "./query.js";
import type { Predicate } from "./predicate.js";

export abstract class PageEvent<T> {
  constructor(readonly page: string, readonly id: unknown, readonly model: T) {}
}

export abstract class BeforePageEvent<T> extends PageEvent<T> {
  canceled = false;
  cancelMessage?: string;
  readonly errors: Record<string, string[]> = {};
  /** Stops the operation. Reads answer 403, writes 409 (as in C#). */
  cancel(reason: string): void {
    this.canceled = true;
    this.cancelMessage = reason;
  }
  /** Adds a field error; all errors come back together as one 400. */
  addError(field: string, message: string): void {
    (this.errors[field] ??= []).push(message);
  }
}

export class Listing<T> extends BeforePageEvent<T | undefined> {
  readonly filters: Predicate[] = [];
  readonly acceptedFilters = new Set<string>();
  constructor(page: string, public query: PageQuery) { super(page, undefined, undefined); }
  /** Adds a filter to the query (entity field names). C#: AddFilter(expression). */
  addFilter(filter: Predicate): void { this.filters.push(filter); }
  /** Lets an f.{key} filter through that isn't a search field; handle it with addFilter. C#: AcceptFilter. */
  acceptFilter(key: string): void { this.acceptedFilters.add(key.toLowerCase()); }
}
export class Listed<T> extends PageEvent<undefined> {
  constructor(page: string, readonly query: PageQuery, readonly result: PagedResult<T>) { super(page, undefined, undefined); }
}
export class Viewing<T> extends BeforePageEvent<T | undefined> {
  constructor(page: string, id: unknown) { super(page, id, undefined); }
}
export class Viewed<T> extends PageEvent<T> {}
export class Validating<T> extends BeforePageEvent<T> {
  get isNew(): boolean { return this.id === null; }
}
export class Creating<T> extends BeforePageEvent<T> {
  constructor(page: string, model: T) { super(page, null, model); }
}
export class Created<T> extends PageEvent<T> {}
export class Updating<T> extends BeforePageEvent<T> {
  constructor(page: string, id: unknown, model: T, readonly original: T) { super(page, id, model); }
}
export class Updated<T> extends PageEvent<T> {}
export class Deleting<T> extends BeforePageEvent<T> {}
export class Deleted<T> extends PageEvent<T> {}
export class Restoring<T> extends BeforePageEvent<T> {}
export class Restored<T> extends PageEvent<T> {}
export class Purging<T> extends BeforePageEvent<T> {}
export class Purged<T> extends PageEvent<T> {}

/** Override the methods you need. Register with engine.addEvents(Model, new MyEvents()). */
export abstract class CrudPageEvents<T> {
  /** Lower runs first. */
  order = 0;
  onListing?(e: Listing<T>): void | Promise<void>;
  onListed?(e: Listed<T>): void | Promise<void>;
  onViewing?(e: Viewing<T>): void | Promise<void>;
  onViewed?(e: Viewed<T>): void | Promise<void>;
  onValidating?(e: Validating<T>): void | Promise<void>;
  onCreating?(e: Creating<T>): void | Promise<void>;
  onCreated?(e: Created<T>): void | Promise<void>;
  onUpdating?(e: Updating<T>): void | Promise<void>;
  onUpdated?(e: Updated<T>): void | Promise<void>;
  onDeleting?(e: Deleting<T>): void | Promise<void>;
  onDeleted?(e: Deleted<T>): void | Promise<void>;
  onRestoring?(e: Restoring<T>): void | Promise<void>;
  onRestored?(e: Restored<T>): void | Promise<void>;
  onPurging?(e: Purging<T>): void | Promise<void>;
  onPurged?(e: Purged<T>): void | Promise<void>;
}

/** Code around every operation of every page (C#: ICrudBehavior<TModel>), e.g. logging or timing. */
export interface CrudBehavior {
  order?: number;
  around(context: { page: string; action: CrudAction; operation: string; args: unknown[] }, next: () => Promise<unknown>): Promise<unknown>;
}
