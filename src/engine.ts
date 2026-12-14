/**
 * The engine (C#: CrudService<TModel, TEntity>, CrudQueryBuilder, PageMapper, CrudEventPublisher and the DI wiring).
 * One generic service runs every page: permissions, tenant isolation, row rules, restricted fields, validation,
 * events and soft delete are enforced here, once, for all pages.
 */
import type { Constructor } from "./decorators.js";
import type { CrudAction, RowState, ValueKind } from "./enums.js";
import { CrudConflictError, CrudForbiddenError, CrudNotFoundError, CrudValidationError } from "./errors.js";
import {
  BeforePageEvent, Created, Creating, Deleted, Deleting, Listed, Listing, Purged, Purging, Restored, Restoring,
  Updated, Updating, Validating, Viewed, Viewing, type CrudBehavior, type CrudPageEvents,
} from "./events.js";
import { PageRegistry, type PageMetadata, type PropertyMetadata } from "./metadata.js";
import { defaultOptions, type CrudEngineOptions } from "./options.js";
import { and, compare, evaluate, or, TRUE, type Predicate } from "./predicate.js";
import type { PagedResult, PageQuery } from "./query.js";
import { buildSchema, type LookupItem, type PageSchema } from "./schema.js";
import {
  ClaimsPermissionProvider, convertValue, CrudAccess, resolveTenant,
  type CrudUser, type PermissionProvider, type RowRule, type TenantContext,
} from "./security.js";
import type { CrudStore, Row } from "./store.js";
import { validateProperty } from "./validation.js";

type Model = Record<string, unknown>;
type DeepPartialInput = Record<string, unknown>;

export interface CrudEngineConfig {
  store: CrudStore;
  options?: Partial<CrudEngineOptions>;
  /** Builds the permission provider for a caller. Default: ClaimsPermissionProvider (deny by default). */
  permissions?: (user: CrudUser) => PermissionProvider;
  /** Clock for audit fields (tests can fix it). */
  now?: () => Date;
}

export interface SessionInput {
  user: CrudUser;
  /** The active tenant. Default: resolved from the user's tenant claims (one membership, or none). */
  tenant?: TenantContext;
  permissions?: PermissionProvider;
}

export class CrudEngine {
  readonly options: CrudEngineOptions;
  readonly registry: PageRegistry;
  readonly store: CrudStore;
  private readonly events = new Map<Function, CrudPageEvents<any>[]>();
  private readonly behaviors: CrudBehavior[] = [];
  private readonly rowRules = new Map<Function, RowRule[]>();
  private readonly permissionFactory: (user: CrudUser) => PermissionProvider;
  readonly now: () => Date;
  private verified = false;

  constructor(config: CrudEngineConfig) {
    this.options = { ...defaultOptions, ...config.options, auditFields: { ...defaultOptions.auditFields, ...config.options?.auditFields } };
    this.registry = new PageRegistry(this.options);
    this.store = config.store;
    this.permissionFactory = config.permissions
      ?? (user => new ClaimsPermissionProvider(user, { purgeNeedsExplicitPermission: this.options.purgeNeedsExplicitPermission }));
    this.now = config.now ?? (() => new Date());
  }

  /** Registers page models (C#: AddPagesFrom). Each is checked as it is added. */
  addPages(...models: Constructor[]): this {
    for (const model of models) this.registry.add(model);
    this.verified = false;
    return this;
  }

  /** Runs the cross-page checks. Called on first use; call it at startup to fail fast. */
  verify(): this {
    this.registry.verify();
    this.verified = true;
    return this;
  }

  /** Page events for a model (C#: a CrudPageEvents<TModel> class registered in DI). */
  addEvents<T>(model: Constructor<T>, handler: CrudPageEvents<T>): this {
    const list = this.events.get(model) ?? [];
    list.push(handler);
    list.sort((a, b) => a.order - b.order);
    this.events.set(model, list);
    return this;
  }

  /** A custom row rule for an entity, applied on every page over it (C#: ICrudRowRule<TEntity>). */
  addRowRule(entity: Constructor, rule: RowRule): this {
    const list = this.rowRules.get(entity) ?? [];
    list.push(rule);
    this.rowRules.set(entity, list);
    return this;
  }

  /** Code around every operation (C#: ICrudBehavior<TModel>). */
  use(behavior: CrudBehavior): this {
    this.behaviors.push(behavior);
    this.behaviors.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    return this;
  }

  /** A per-request view of the engine for one caller (C#: a DI scope). */
  session(input: SessionInput): CrudSession {
    if (!this.verified) this.verify();
    const tenant = input.tenant ?? resolveTenant(input.user, null);
    const permissions = input.permissions ?? this.permissionFactory(input.user);
    return new CrudSession(this, input.user, tenant, permissions, new CrudAccess(permissions, input.user, tenant, this.rowRules));
  }

  /** @internal */
  handlers(model: Function): CrudPageEvents<any>[] { return this.events.get(model) ?? []; }
  /** @internal */
  behaviorList(): CrudBehavior[] { return this.behaviors; }
}

export class CrudSession {
  private readonly services = new Map<string, CrudService<any>>();

  constructor(
    readonly engine: CrudEngine,
    readonly user: CrudUser,
    readonly tenant: TenantContext,
    readonly permissions: PermissionProvider,
    readonly access: CrudAccess,
  ) {}

  /** The service of a page, by model class or page id. */
  page<T extends object>(model: Constructor<T>): CrudService<T>;
  page(id: string): CrudService<Model>;
  page(target: Constructor | string): CrudService<any> {
    const meta = typeof target === "string" ? this.engine.registry.get(target) : this.engine.registry.getByModel(target);
    if (!meta) throw new CrudNotFoundError("page", target);
    let service = this.services.get(meta.id);
    if (!service) this.services.set(meta.id, (service = new CrudService(this, meta)));
    return service;
  }
}

function parseInput(property: PropertyMetadata, raw: unknown): { value?: unknown; error?: string } {
  if (raw === null || raw === undefined) return { value: null };
  switch (property.kind) {
    case "string":
      return typeof raw === "string" ? { value: raw } : { error: `${property.label} must be text.` };
    case "number":
      if (typeof raw === "number" && Number.isFinite(raw)) return { value: raw };
      if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) return { value: Number(raw) };
      return { error: `${property.label} must be a number.` };
    case "boolean":
      return typeof raw === "boolean" ? { value: raw } : { error: `${property.label} must be true or false.` };
    case "date": {
      const d = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : new Date(NaN);
      return Number.isNaN(d.getTime()) ? { error: `${property.label} must be a date.` } : { value: d };
    }
  }
}

/** The one generic service that runs a page (C#: CrudService<TModel, TEntity>). */
export class CrudService<T extends object> {
  constructor(private readonly session: CrudSession, readonly page: PageMetadata) {}

  private get engine() { return this.session.engine; }
  private get options() { return this.session.engine.options; }
  private get store() { return this.session.engine.store; }
  private get tenant() { return this.session.tenant; }
  private get access() { return this.session.access; }

  // ============================================================ public operations (behaviors → permission → core)

  list(query: PageQuery = {}): Promise<PagedResult<T>> {
    return this.run("view", "list", [query], () => this.listRows(query, "active"));
  }

  get(id: unknown): Promise<T> {
    return this.run("view", "get", [id], () => this.getCore(id));
  }

  create(input: Partial<T> | DeepPartialInput): Promise<T> {
    return this.run("create", "create", [input], () => this.createCore(input as DeepPartialInput));
  }

  update(id: unknown, input: Partial<T> | DeepPartialInput): Promise<T> {
    return this.run("update", "update", [id, input], () => this.updateCore(id, input as DeepPartialInput));
  }

  delete(id: unknown): Promise<void> {
    return this.run("delete", "delete", [id], () => this.deleteCore(id));
  }

  listDeleted(query: PageQuery = {}): Promise<PagedResult<T>> {
    return this.run(["restore", "purge"], "listDeleted", [query], () => {
      this.ensureSoftDelete();
      return this.listRows(query, "deleted");
    });
  }

  restore(id: unknown): Promise<T> {
    return this.run("restore", "restore", [id], () => this.restoreCore(id));
  }

  purge(id: unknown): Promise<void> {
    return this.run("purge", "purge", [id], () => this.purgeCore(id));
  }

  /** Options for drop-downs on other pages: { value, text } rows the caller can see (C#: LookupAsync). */
  async lookup(search?: string | null, ids?: string[] | null, take = 20): Promise<LookupItem[]> {
    await this.ensurePermitted("view");
    await this.access.prepare(this.page);
    const text = this.page.lookupText;
    let where = await this.readScope("active");
    if (ids && ids.length) {
      const keys = ids.map(i => this.parseKey(i));
      where = and(where, compare(this.page.key.name, "in", keys));
    } else if (search) {
      where = and(where, compare(text.name, "contains", search, { ignoreCase: true, arabic: this.options.textNormalization === "arabic" }));
    }
    const rows = await this.store.find(this.page.table, {
      where, orderBy: [{ field: text.name, descending: false }], take: Math.min(Math.max(take, 1), this.options.maxPageSize),
    });
    const hidden = (await this.access.fieldAccess(this.page)).hidden;
    return rows.map(r => ({ value: r[this.page.key.name], text: hidden.has(text.name) ? String(r[this.page.key.name]) : String(r[text.name] ?? "") }));
  }

  /** Whether the caller can see a row (tenant, row rules, fixed filters). Used to check lookups. */
  async isVisible(id: unknown): Promise<boolean> {
    await this.access.prepare(this.page);
    const key = this.tryParseKey(id);
    if (key === undefined) return false;
    return (await this.store.count(this.page.table, and(await this.readScope("active"), compare(this.page.key.name, "eq", key)))) > 0;
  }

  /** Remote check for a unique field (C#: IsUniqueAsync), e.g. while the user types. */
  async isUnique(field: string, value: string | null, excludeId?: unknown, others: Record<string, string | null> = {}): Promise<boolean> {
    await this.access.prepare(this.page);
    const property = this.page.find(field);
    if (property && (await this.access.fieldAccess(this.page)).hidden.has(property.name))
      throw new CrudValidationError("field", `You can't check '${property.name}'.`);
    if (!property?.unique) throw new CrudValidationError("field", `'${field}' isn't a unique field.`);
    const typed = value === null || value === "" ? null : this.parseFilterValue(property, value, "value");
    const within = property.unique.within ? this.page.find(property.unique.within) : undefined;
    const withinRaw = within ? Object.entries(others).find(([k]) => k.toLowerCase() === within.name.toLowerCase())?.[1] : undefined;
    const model: Model = { [property.name]: typed };
    if (within) model[within.name] = withinRaw ? this.parseFilterValue(within, withinRaw, within.name) : null;
    const key = excludeId === undefined || excludeId === null ? null : this.parseKey(excludeId);
    return !(await this.existsWithValue(property, model, key));
  }

  /** Runs the save-time validation without saving (C#: ValidateAsync). Throws CrudValidationError. */
  async validate(input: Partial<T> | DeepPartialInput, id?: unknown): Promise<void> {
    this.ensureCanWrite();
    await this.access.prepare(this.page);
    const model = this.readInput(input as DeepPartialInput);
    const key = id === undefined || id === null ? null : this.parseKey(id);
    if (key === null) this.clearReadOnlyFields(model);
    else {
      const entity = await this.findForUpdate(key, "active");
      if (entity) this.keepReadOnlyFields(model, entity);
    }
    await this.validateCore(model, key);
  }

  /** The JSON page schema any UI can render (C#: GET /api/crud/{page}/schema). */
  async schema(): Promise<PageSchema> {
    await this.ensurePermitted("view");
    await this.access.prepare(this.page);
    const allowed = async (action: CrudAction) =>
      !(this.page.apiReadOnly && action !== "view") && await this.session.permissions.isAllowed(this.page.permission, action);
    const fieldAccess = await this.access.fieldAccess(this.page);
    const lookups = new Map<string, LookupItem[] | undefined>();
    for (const p of this.page.properties) {
      if (!p.lookup || !p.field) continue;
      const target = this.session.page(p.lookup.page());
      let options: LookupItem[] | undefined;
      if (p.lookup.preload && await this.session.permissions.isAllowed(target.page.permission, "view"))
        options = await target.lookup(null, null, this.options.maxPageSize);
      lookups.set(p.name, options);
    }
    return buildSchema(this.page, {
      hidden: fieldAccess.hidden,
      readOnly: fieldAccess.readOnly,
      permissions: {
        view: await allowed("view"), create: await allowed("create"), update: await allowed("update"), delete: await allowed("delete"),
        restore: this.page.isSoftDelete && await allowed("restore"),
        purge: this.page.isSoftDelete && await allowed("purge"),
      },
      lookupPage: p => this.engine.registry.getByModel(p.lookup!.page()).id,
      lookupOptions: lookups,
      caseInsensitive: this.options.caseInsensitiveText,
    });
  }

  // ============================================================ pipeline

  private async run<R>(action: CrudAction | CrudAction[], operation: string, args: unknown[], core: () => Promise<R>): Promise<R> {
    const actions = Array.isArray(action) ? action : [action];
    let next: () => Promise<unknown> = async () => {
      await this.ensurePermitted(...actions);
      return core();
    };
    for (const behavior of [...this.engine.behaviorList()].reverse()) {
      const inner = next;
      next = () => behavior.around({ page: this.page.id, action: actions[0], operation, args }, inner);
    }
    return (await next()) as R;
  }

  /** Deny by default: the caller needs one of the actions on this page (C#: EnsurePermittedAsync). */
  private async ensurePermitted(...actions: CrudAction[]): Promise<void> {
    if (!this.options.enforcePermissionsInService) return;
    for (const action of actions)
      if (await this.session.permissions.isAllowed(this.page.permission, action)) return;
    throw new CrudForbiddenError(`You don't have permission for this action on '${this.page.id}'.`);
  }

  private async publish(name: string, e: object): Promise<void> {
    for (const handler of this.engine.handlers(this.page.model)) {
      const method = (handler as unknown as Record<string, unknown>)[name];
      if (typeof method === "function") await method.call(handler, e);
    }
  }

  private throwIfStopped(e: BeforePageEvent<unknown>, cancelMeansForbidden = false): void {
    if (Object.keys(e.errors).length > 0) throw new CrudValidationError(e.errors);
    if (e.canceled) {
      const reason = e.cancelMessage ?? "The operation was canceled.";
      throw cancelMeansForbidden ? new CrudForbiddenError(reason) : new CrudConflictError(reason);
    }
  }

  // ============================================================ scopes

  private rowState(state: RowState): Predicate {
    if (!this.page.isSoftDelete || state === "any") return TRUE;
    return compare(this.page.softDeleteFlag!, "eq", state === "deleted");
  }

  private tenantEquals(tenantId: unknown): Predicate {
    return compare(this.page.tenantProperty!, "eq", tenantId);
  }

  private noActiveTenant(): CrudForbiddenError {
    return new CrudForbiddenError(`'${this.page.id}' needs an active tenant. Select a tenant and try again.`);
  }

  /** C#: CrudQueryBuilder.ApplyTenantScope. */
  private tenantScope(forWrite: boolean): Predicate {
    const { tenantId, isHost } = this.tenant;
    switch (this.page.tenancy) {
      case "tenant":
        if (tenantId === null || tenantId === undefined) {
          if (isHost) return TRUE;
          throw this.noActiveTenant();
        }
        return this.tenantEquals(tenantId);
      case "sharedWithTenantRows":
        if (tenantId === null || tenantId === undefined) {
          if (!isHost) throw this.noActiveTenant();
          return forWrite ? this.tenantEquals(null) : TRUE;
        }
        return forWrite ? this.tenantEquals(tenantId) : or(this.tenantEquals(tenantId), this.tenantEquals(null));
      default:
        return TRUE;
    }
  }

  private fixedFilters(): Predicate {
    return and(...this.page.properties
      .filter(p => p.filters.length > 0)
      .map(p => or(...p.filters.map(v => compare(p.name, "eq", v)))));
  }

  private async readScope(state: RowState): Promise<Predicate> {
    return and(this.rowState(state), this.fixedFilters(), this.tenantScope(false), await this.access.rowFilter(this.page));
  }

  private async findForUpdate(key: unknown, state: RowState): Promise<Row | undefined> {
    const where = and(this.rowState(state), this.tenantScope(true), await this.access.rowFilter(this.page), compare(this.page.key.name, "eq", key));
    return (await this.store.find(this.page.table, { where, take: 1 }))[0];
  }

  private async findForRead(key: unknown): Promise<Row | undefined> {
    const where = and(await this.readScope("active"), compare(this.page.key.name, "eq", key));
    return (await this.store.find(this.page.table, { where, take: 1 }))[0];
  }

  /** New and changed rows must stay inside the caller's row scope (C#: EnsureInRowScope). */
  private async ensureInRowScope(entity: Row): Promise<void> {
    const filter = await this.access.rowFilter(this.page);
    if (filter && !evaluate(filter, entity))
      throw new CrudForbiddenError(`This ${this.page.itemTitle} would be outside the rows you may change.`);
  }

  private ensureCanWrite(): void {
    if (this.page.tenancy === "shared" && !this.tenant.isHost)
      throw new CrudForbiddenError(`'${this.page.id}' is shared data; only the host can change it.`);
  }

  private ensureSoftDelete(): void {
    if (!this.page.isSoftDelete)
      throw new CrudValidationError("page", `'${this.page.id}' deletes rows permanently; it has no deleted rows.`);
  }

  // ============================================================ parsing and mapping

  private tryParseKey(id: unknown): unknown {
    if (this.page.key.kind === "number") {
      const n = typeof id === "number" ? id : Number(id);
      return Number.isFinite(n) && String(id).trim() !== "" ? n : undefined;
    }
    return id === null || id === undefined ? undefined : String(id);
  }

  private parseKey(id: unknown): unknown {
    const key = this.tryParseKey(id);
    if (key === undefined) throw new CrudValidationError("id", `'${String(id)}' isn't a valid key.`);
    return key;
  }

  private parseFilterValue(property: PropertyMetadata, text: string, field: string): unknown {
    const value = convertValue(text, property.kind);
    if (value === undefined) throw new CrudValidationError(field, `'${text}' isn't a valid ${property.kind} for '${property.name}'.`);
    return value;
  }

  /** Builds a model from request JSON: known properties only, names matched ignoring case, values type-checked. */
  private readInput(input: DeepPartialInput): Model {
    const model = new this.page.model() as Model;
    const errors: Record<string, string[]> = {};
    for (const [rawName, raw] of Object.entries(input ?? {})) {
      const property = this.page.find(rawName);
      if (!property) continue; // unknown JSON members are ignored, as in ASP.NET Core
      const parsed = parseInput(property, raw);
      if (parsed.error) (errors[property.name] ??= []).push(parsed.error);
      else model[property.name] = parsed.value;
    }
    if (Object.keys(errors).length > 0) throw new CrudValidationError(errors);
    return model;
  }

  private toModel(row: Row): T {
    const model = new this.page.model() as Model;
    for (const p of this.page.properties) model[p.name] = row[p.name] instanceof Date ? new Date(row[p.name] as Date) : row[p.name] ?? null;
    return model as T;
  }

  /** Hidden restricted values read as null (C#: Redact). */
  private async redact(model: T): Promise<T> {
    for (const name of (await this.access.fieldAccess(this.page)).hidden) (model as Model)[name] = null;
    return model;
  }

  /** Only fields and server-set values are written: no over-posting (C#: PageMapper). */
  private applyToEntity(model: Model, entity: Row): void {
    for (const p of this.page.properties)
      if ((p.field || p.isServerSet) && !p.isKey) entity[p.name] = model[p.name];
  }

  private defaultOf(p: PropertyMetadata): unknown {
    return p.defaultValue === undefined ? null : p.defaultValue;
  }

  private clearReadOnlyFields(model: Model): void {
    const readOnly = this.access_fields().readOnly;
    for (const p of this.page.properties)
      if (readOnly.has(p.name) || p.isServerSet) model[p.name] = this.defaultOf(p);
  }

  private keepReadOnlyFields(model: Model, entity: Row): void {
    const readOnly = this.access_fields().readOnly;
    for (const p of this.page.properties)
      if (readOnly.has(p.name) || p.isServerSet) model[p.name] = entity[p.name] ?? null;
  }

  private fieldCache?: { hidden: Set<string>; readOnly: Set<string> };
  private access_fields() {
    if (!this.fieldCache) throw new Error("Field access wasn't prepared.");
    return this.fieldCache;
  }
  private async prepare(): Promise<void> {
    await this.access.prepare(this.page);
    this.fieldCache = await this.access.fieldAccess(this.page);
  }

  private convertUser(kind: ValueKind | undefined): unknown {
    if (this.session.user.id === null) return null;
    return convertValue(this.session.user.id, kind ?? "string") ?? null;
  }

  private stamp(entity: Row, isNew: boolean): void {
    const audit = this.page.audit;
    const now = this.engine.now();
    if (isNew) {
      if (audit.createdAt) entity[audit.createdAt] = now;
      if (audit.createdBy) entity[audit.createdBy] = this.convertUser(this.page.entityKinds.get(audit.createdBy));
      if (this.page.softDeleteFlag) entity[this.page.softDeleteFlag] = false;
      if (this.page.tenantProperty) {
        const tenantId = this.tenant.tenantId ?? null;
        if (tenantId === null && this.page.tenancy === "tenant")
          throw new CrudForbiddenError(`Creating ${this.page.itemTitle} needs an active tenant.`);
        if (tenantId === null && !this.tenant.isHost) throw this.noActiveTenant();
        entity[this.page.tenantProperty] = tenantId; // null = shared row (host only, sharedWithTenantRows)
      }
    } else {
      if (audit.modifiedAt) entity[audit.modifiedAt] = now;
      if (audit.modifiedBy) entity[audit.modifiedBy] = this.convertUser(this.page.entityKinds.get(audit.modifiedBy));
    }
  }

  // ============================================================ validation

  private async existsWithValue(property: PropertyMetadata, model: Model, excludeKey: unknown): Promise<boolean> {
    const value = model[property.name];
    if (value === null || value === undefined || value === "") return false;
    const within = property.unique?.within ? this.page.find(property.unique.within) : undefined;
    const where = and(
      this.rowState("active"),
      compare(property.name, "eq", value, { ignoreCase: property.kind === "string" && this.options.caseInsensitiveText }),
      within ? compare(within.name, "eq", model[within.name] ?? null) : null,
      property.unique?.perTenant === false ? null : this.tenantScope(false),
      excludeKey === null || excludeKey === undefined ? null : compare(this.page.key.name, "ne", excludeKey),
    );
    return (await this.store.count(this.page.table, where)) > 0;
  }

  /** Attributes, unique values, lookups and the Validating event; all errors in one 400 (C#: ValidateCoreAsync). */
  private async validateCore(model: Model, existingKey: unknown): Promise<void> {
    const errors: Record<string, string[]> = {};
    const add = (field: string, message: string) => (errors[field] ??= []).push(message);
    const fields = this.page.properties.filter(p => p.field);
    for (const p of fields) for (const message of validateProperty(p, model[p.name])) add(p.name, message);
    for (const p of fields) {
      if (errors[p.name]) continue;
      if (p.unique && await this.existsWithValue(p, model, existingKey))
        add(p.name, `${p.label} '${String(model[p.name])}' is already used.`);
      if (p.lookup && model[p.name] !== null && model[p.name] !== undefined) {
        const target = this.session.page(p.lookup.page());
        if (!(await target.isVisible(model[p.name]))) add(p.name, `${p.label}: '${String(model[p.name])}' isn't a valid choice.`);
      }
    }
    const validating = new Validating<T>(this.page.id, existingKey, model as T);
    await this.publish("onValidating", validating);
    for (const [field, messages] of Object.entries(validating.errors)) for (const m of messages) add(field, m);
    if (Object.keys(errors).length > 0) throw new CrudValidationError(errors);
  }

  // ============================================================ core steps

  private async listRows(query: PageQuery, state: RowState): Promise<PagedResult<T>> {
    await this.prepare();
    const filters = query.filters ?? {};
    this.access.ensureNotProbing(this.page, Object.keys(filters), (query.sort ?? []).map(s => s.field));
    const listing = new Listing<T>(this.page.id, query);
    await this.publish("onListing", listing);
    this.throwIfStopped(listing, true);
    query = listing.query;

    const searchFilter = this.buildSearch(query.filters ?? {}, listing.acceptedFilters);
    const { page, size } = this.normalizePaging(query.page, query.size);
    const where = and(await this.readScope(state), searchFilter, ...listing.filters);
    const orderBy = this.buildSort(query.sort ?? []);
    const total = await this.store.count(this.page.table, where);
    const rows = await this.store.find(this.page.table, { where, orderBy, skip: (page - 1) * size, take: size });
    const items: T[] = [];
    for (const row of rows) items.push(await this.redact(this.toModel(row)));
    const result: PagedResult<T> = { items, total, page, size };
    await this.publish("onListed", new Listed<T>(this.page.id, query, result));
    return result;
  }

  private normalizePaging(page?: number, size?: number): { page: number; size: number } {
    const p = page ?? 1;
    const s = size ?? this.options.defaultPageSize;
    if (!Number.isInteger(p) || p < 1) throw new CrudValidationError("page", "Page must be 1 or greater.");
    if (!Number.isInteger(s) || s < 1) throw new CrudValidationError("size", "Size must be 1 or greater.");
    return { page: p, size: Math.min(s, this.options.maxPageSize) };
  }

  private buildSort(sort: { field: string; descending?: boolean }[]): { field: string; descending: boolean }[] {
    const order = sort.length === 0
      ? this.page.defaultSort.map(s => ({ ...s }))
      : sort.map(s => {
          const p = this.page.find(s.field);
          if (!p || !(p.grid?.sortable || p.isKey)) throw new CrudValidationError("sort", `You can't sort on '${s.field}'.`);
          return { field: p.name, descending: s.descending === true };
        });
    if (!order.some(o => o.field === this.page.key.name)) order.push({ field: this.page.key.name, descending: false }); // stable paging
    return order;
  }

  /** f.* filters to a predicate (C#: CrudQueryBuilder.ApplyFilters). */
  private buildSearch(filters: Record<string, string>, accepted: Set<string>): Predicate {
    const parts: Predicate[] = [];
    const ranges = new Map<PropertyMetadata, { from?: string; to?: string }>();
    for (const [key, text] of Object.entries(filters)) {
      if (accepted.has(key.toLowerCase())) continue;
      const [name, suffix] = key.split(".");
      const property = this.page.find(name);
      const op = property?.search?.op ?? (property?.lookup ? "eq" : undefined);
      const rangeKey = suffix === "from" || suffix === "to";
      if (!property || !op || (suffix !== undefined && !(op === "between" && rangeKey)) || (op === "between" && !rangeKey))
        throw new CrudValidationError(key, `'${key}' isn't a searchable field.`);
      if (text === "") continue;
      if (op === "between") {
        const range = ranges.get(property) ?? {};
        range[suffix as "from" | "to"] = text;
        ranges.set(property, range);
        continue;
      }
      const extra = this.textOptions(property);
      switch (op) {
        case "in": {
          const values = text.split(/[,،]/).map(v => v.trim()).filter(Boolean).map(v => this.parseFilterValue(property, v, key));
          parts.push(compare(property.name, "in", values, extra));
          break;
        }
        case "isNull":
          parts.push(compare(property.name, "isNull", this.parseFilterValue({ ...property, kind: "boolean" }, text, key)));
          break;
        case "contains":
        case "startsWith":
          parts.push(compare(property.name, op, text, extra));
          break;
        default: {
          const map = { eq: "eq", notEq: "ne", gt: "gt", gte: "gte", lt: "lt", lte: "lte" } as const;
          parts.push(compare(property.name, map[op as keyof typeof map], this.parseFilterValue(property, text, key), extra));
        }
      }
    }
    for (const [property, range] of ranges) {
      if (range.from !== undefined) parts.push(compare(property.name, "gte", this.parseFilterValue(property, range.from, `${property.name}.from`)));
      if (range.to !== undefined) parts.push(compare(property.name, "lte", this.parseFilterValue(property, range.to, `${property.name}.to`)));
    }
    return and(...parts);
  }

  private textOptions(property: PropertyMetadata): { ignoreCase?: boolean; arabic?: boolean } {
    if (property.kind !== "string") return {};
    const textCase = property.search?.case ?? "default";
    const normalization = property.search?.normalization ?? "default";
    return {
      ignoreCase: textCase === "insensitive" || (textCase === "default" && this.options.caseInsensitiveText),
      arabic: normalization === "arabic" || (normalization === "default" && this.options.textNormalization === "arabic"),
    };
  }

  private async getCore(id: unknown): Promise<T> {
    await this.prepare();
    const key = this.parseKey(id);
    const viewing = new Viewing<T>(this.page.id, key);
    await this.publish("onViewing", viewing);
    this.throwIfStopped(viewing, true);
    const row = await this.findForRead(key);
    if (!row) throw new CrudNotFoundError(this.page.id, id);
    const model = this.toModel(row);
    await this.publish("onViewed", new Viewed<T>(this.page.id, key, model));
    return this.redact(model);
  }

  private async createCore(input: DeepPartialInput): Promise<T> {
    this.ensureCanWrite();
    await this.prepare();
    const model = this.readInput(input);
    this.clearReadOnlyFields(model);
    await this.validateCore(model, null);
    const creating = new Creating<T>(this.page.id, model as T);
    await this.publish("onCreating", creating);
    this.throwIfStopped(creating);
    const entity = { ...(new this.page.entity() as Row) };
    this.applyToEntity(model, entity);
    this.stamp(entity, true);
    await this.ensureInRowScope(entity);
    const saved = await this.store.insert(this.page.table, this.page.key.name, entity);
    const result = this.toModel(saved);
    await this.publish("onCreated", new Created<T>(this.page.id, saved[this.page.key.name], result));
    return this.redact(result);
  }

  private async updateCore(id: unknown, input: DeepPartialInput): Promise<T> {
    this.ensureCanWrite();
    await this.prepare();
    const key = this.parseKey(id);
    const entity = await this.findForUpdate(key, "active");
    if (!entity) throw new CrudNotFoundError(this.page.id, id);
    const model = this.readInput(input);
    this.keepReadOnlyFields(model, entity);
    await this.validateCore(model, key);
    const updating = new Updating<T>(this.page.id, key, model as T, this.toModel(entity));
    await this.publish("onUpdating", updating);
    this.throwIfStopped(updating);
    this.applyToEntity(model, entity);
    this.stamp(entity, false);
    await this.ensureInRowScope(entity);
    await this.store.update(this.page.table, this.page.key.name, key, entity);
    const result = this.toModel(entity);
    await this.publish("onUpdated", new Updated<T>(this.page.id, key, result));
    return this.redact(result);
  }

  private async deleteCore(id: unknown): Promise<void> {
    this.ensureCanWrite();
    await this.prepare();
    const key = this.parseKey(id);
    const entity = await this.findForUpdate(key, "active");
    if (!entity) throw new CrudNotFoundError(this.page.id, id);
    const model = this.toModel(entity);
    const deleting = new Deleting<T>(this.page.id, key, model);
    await this.publish("onDeleting", deleting);
    this.throwIfStopped(deleting);
    await this.ensureNotReferenced(key);
    if (this.page.isSoftDelete) {
      entity[this.page.softDeleteFlag!] = true;
      if (this.page.audit.deletedAt) entity[this.page.audit.deletedAt] = this.engine.now();
      if (this.page.audit.deletedBy) entity[this.page.audit.deletedBy] = this.convertUser(this.page.entityKinds.get(this.page.audit.deletedBy));
      await this.store.update(this.page.table, this.page.key.name, key, entity);
    } else {
      await this.store.remove(this.page.table, this.page.key.name, key);
    }
    await this.publish("onDeleted", new Deleted<T>(this.page.id, key, model));
  }

  /** A row that other pages still point to (through @Lookup) can't be deleted (C#: EnsureNotReferencedAsync). */
  private async ensureNotReferenced(key: unknown): Promise<void> {
    for (const other of this.engine.registry.all()) {
      for (const p of other.properties) {
        if (!p.lookup || p.lookup.page() !== this.page.model) continue;
        const active = other.isSoftDelete ? compare(other.softDeleteFlag!, "eq", false) : TRUE;
        if (await this.store.count(other.table, and(active, compare(p.name, "eq", key))) > 0)
          throw new CrudConflictError(`${this.page.itemTitle} is still used in ${other.title}; remove it there first.`);
      }
    }
  }

  private async restoreCore(id: unknown): Promise<T> {
    this.ensureSoftDelete();
    this.ensureCanWrite();
    await this.prepare();
    const key = this.parseKey(id);
    const entity = await this.findForUpdate(key, "deleted");
    if (!entity) throw new CrudNotFoundError(this.page.id, id);
    const model = this.toModel(entity);
    const restoring = new Restoring<T>(this.page.id, key, model);
    await this.publish("onRestoring", restoring);
    this.throwIfStopped(restoring);
    for (const p of this.page.properties)
      if (p.unique && await this.existsWithValue(p, model as Model, key))
        throw new CrudConflictError(`${p.label} '${String((model as Model)[p.name])}' is now used by another ${this.page.itemTitle}; change or delete that one before restoring.`);
    entity[this.page.softDeleteFlag!] = false;
    if (this.page.audit.deletedAt) entity[this.page.audit.deletedAt] = null;
    if (this.page.audit.deletedBy) entity[this.page.audit.deletedBy] = null;
    await this.store.update(this.page.table, this.page.key.name, key, entity);
    const result = this.toModel(entity);
    await this.publish("onRestored", new Restored<T>(this.page.id, key, result));
    return this.redact(result);
  }

  private async purgeCore(id: unknown): Promise<void> {
    this.ensureSoftDelete();
    this.ensureCanWrite();
    await this.prepare();
    const key = this.parseKey(id);
    const entity = await this.findForUpdate(key, "deleted");
    if (!entity) throw new CrudNotFoundError(this.page.id, id);
    const model = this.toModel(entity);
    const purging = new Purging<T>(this.page.id, key, model);
    await this.publish("onPurging", purging);
    this.throwIfStopped(purging);
    await this.store.remove(this.page.table, this.page.key.name, key);
    await this.publish("onPurged", new Purged<T>(this.page.id, key, model));
  }
}

