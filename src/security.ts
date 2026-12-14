import type { CrudAction, ValueKind } from "./enums.js";
import { CrudForbiddenError, CrudValidationError } from "./errors.js";
import type { PageMetadata } from "./metadata.js";
import { and, compare, FALSE, type Predicate } from "./predicate.js";

/** The caller (C#: ICrudUser plus the ClaimsPrincipal the HTTP layer reads). */
export interface CrudUser {
  /** User id; null for anonymous callers. */
  id: string | null;
  roles?: string[];
  /** Claim values by type, e.g. { permission: ["crud:pools:view"], tenant: ["1"], branch_id: ["3", "4"] }. */
  claims?: Record<string, string[]>;
}

/** The active tenant (C#: ITenantContext). */
export interface TenantContext {
  /** Active tenant id, or null for none (host-only for most operations). */
  tenantId: unknown;
  /** The host role: manages shared data and may act without a tenant. */
  isHost: boolean;
}

export const NoTenant: TenantContext = { tenantId: null, isHost: false };

/** Decides whether the caller may do an action on a page (C#: ICrudPermissionProvider). */
export interface PermissionProvider {
  isAllowed(permission: string, action: CrudAction): Promise<boolean>;
  /** A named right, e.g. "all" (row rules) or "salary:view" (restricted fields). Exact claims only. */
  isAllowedRight(permission: string, right: string): Promise<boolean>;
}

export interface ClaimsPermissionOptions {
  /** Claim type that holds permissions. Default "permission". */
  permissionClaimType?: string;
  /** A role that may do everything (C#: CrudHttpOptions.HostRole). Default "host". */
  hostRole?: string | null;
  purgeNeedsExplicitPermission?: boolean;
}

/**
 * Deny-by-default permissions from the caller's claims (C#: ClaimsPermissionProvider): an action needs
 * crud:{page}:{action}, crud:{page}:* or crud:*, or the host role. Anonymous callers get nothing.
 */
export class ClaimsPermissionProvider implements PermissionProvider {
  private readonly claimType: string;
  private readonly hostRole: string | null;
  private readonly purgeExplicit: boolean;

  constructor(private readonly user: CrudUser, options: ClaimsPermissionOptions = {}) {
    this.claimType = options.permissionClaimType ?? "permission";
    this.hostRole = options.hostRole === undefined ? "host" : options.hostRole;
    this.purgeExplicit = options.purgeNeedsExplicitPermission ?? true;
  }

  private get granted(): Set<string> {
    return new Set((this.user.claims?.[this.claimType] ?? []).map(c => c.toLowerCase()));
  }

  private isHost(): boolean {
    return this.hostRole !== null && (this.user.roles ?? []).includes(this.hostRole);
  }

  async isAllowed(permission: string, action: CrudAction): Promise<boolean> {
    if (this.user.id === null) return false;
    if (this.isHost()) return true;
    const candidates = [`crud:${permission}:${action}`];
    if (!(action === "purge" && this.purgeExplicit)) candidates.push(`crud:${permission}:*`, "crud:*");
    const granted = this.granted;
    return candidates.some(c => granted.has(c.toLowerCase()));
  }

  async isAllowedRight(permission: string, right: string): Promise<boolean> {
    if (this.user.id === null) return false;
    if (this.isHost()) return true;
    return this.granted.has(`crud:${permission}:${right}`.toLowerCase());
  }
}

/** Allows everything and warns once (C#: AllowAllPermissionProvider, used when none is registered). */
export class AllowAllPermissionProvider implements PermissionProvider {
  private static warned = false;
  constructor() {
    if (!AllowAllPermissionProvider.warned) {
      AllowAllPermissionProvider.warned = true;
      console.warn("attritect-ts: no permission provider is set, so all CRUD actions are allowed. Set one before production.");
    }
  }
  async isAllowed(): Promise<boolean> { return true; }
  async isAllowedRight(): Promise<boolean> { return true; }
}

export interface TenantResolveOptions {
  tenantClaimType?: string;
  hostRole?: string | null;
  parse?: (value: string) => unknown;
}

/**
 * Picks the active tenant (C#: HttpTenantContext). A requested tenant (e.g. an X-Tenant header) must be one of the
 * caller's memberships, unless they are host: a forged tenant is a 403. With no request, a single membership is used.
 */
export function resolveTenant(user: CrudUser, requested: string | null | undefined, options: TenantResolveOptions = {}): TenantContext {
  if (user.id === null) return NoTenant;
  const hostRole = options.hostRole === undefined ? "host" : options.hostRole;
  const isHost = hostRole !== null && (user.roles ?? []).includes(hostRole);
  const memberships = [...new Set(user.claims?.[options.tenantClaimType ?? "tenant"] ?? [])];
  let active: string | null;
  if (requested) {
    if (!isHost && !memberships.some(m => m.toLowerCase() === requested.toLowerCase()))
      throw new CrudForbiddenError(`You don't belong to tenant '${requested}'.`);
    active = requested;
  } else {
    active = memberships.length === 1 ? memberships[0] : null;
  }
  const parse = options.parse ?? (v => (/^\d+$/.test(v) ? Number(v) : v));
  return { tenantId: active === null ? null : parse(active), isHost };
}

/** A custom row rule (C#: ICrudRowRule<TEntity>): the rows the current caller may see and change, or null for all. */
export type RowRule = (context: { page: PageMetadata; user: CrudUser; tenant: TenantContext }) =>
  Predicate | null | Promise<Predicate | null>;

export interface FieldAccess {
  hidden: Set<string>;
  readOnly: Set<string>;
}

/** Parses a claim or id value to a property kind; undefined when it doesn't parse. */
export function convertValue(value: string, kind: ValueKind): unknown {
  switch (kind) {
    case "number": { const n = Number(value); return value.trim() !== "" && Number.isFinite(n) ? n : undefined; }
    case "boolean": return value === "true" ? true : value === "false" ? false : undefined;
    case "date": { const d = new Date(value); return Number.isNaN(d.getTime()) ? undefined : d; }
    default: return value;
  }
}

/**
 * Field and row access for one request (C#: CrudAccess). Restricted fields need crud:{page}:{name}:view/edit;
 * row rules (@OwnRows, @ScopeBy, custom rules) apply on every read and write unless the caller has crud:{page}:all.
 */
export class CrudAccess {
  private readonly fields = new Map<string, FieldAccess>();
  private readonly rows = new Map<string, Predicate | null>();

  constructor(
    private readonly permissions: PermissionProvider,
    private readonly user: CrudUser,
    private readonly tenant: TenantContext,
    private readonly rowRules: Map<Function, RowRule[]>,
  ) {}

  async prepare(page: PageMetadata): Promise<void> {
    await this.fieldAccess(page);
    await this.rowFilter(page);
  }

  async fieldAccess(page: PageMetadata): Promise<FieldAccess> {
    const known = this.fields.get(page.id);
    if (known) return known;
    const access: FieldAccess = { hidden: new Set(), readOnly: new Set() };
    for (const p of page.properties) {
      if (p.restriction === undefined) continue;
      const view = await this.permissions.isAllowedRight(page.permission, `${p.restriction}:view`);
      const edit = view && await this.permissions.isAllowedRight(page.permission, `${p.restriction}:edit`);
      if (!view) access.hidden.add(p.name);
      if (!edit) access.readOnly.add(p.name);
    }
    this.fields.set(page.id, access);
    return access;
  }

  hasRowRules(page: PageMetadata): boolean {
    return page.ownRows || page.scopeBy.length > 0 || (this.rowRules.get(page.entity)?.length ?? 0) > 0;
  }

  async rowFilter(page: PageMetadata): Promise<Predicate | null> {
    if (this.rows.has(page.id)) return this.rows.get(page.id)!;
    let filter: Predicate | null = null;
    if (this.hasRowRules(page) && !(await this.permissions.isAllowedRight(page.permission, "all"))) {
      const parts: Predicate[] = [];
      if (page.ownRows) {
        const createdBy = page.audit.createdBy!;
        const kind = page.entityKinds.get(createdBy) ?? "string";
        const id = this.user.id === null ? undefined : convertValue(this.user.id, kind);
        parts.push(id === undefined ? FALSE : compare(createdBy, "eq", id));
      }
      for (const scope of page.scopeBy) {
        const values = (this.user.claims?.[scope.claimType] ?? [])
          .flatMap(v => v.split(",").map(s => s.trim()).filter(Boolean))
          .map(v => convertValue(v, scope.kind))
          .filter(v => v !== undefined);
        parts.push(values.length === 0 ? FALSE : compare(scope.property, "in", values));
      }
      for (const rule of this.rowRules.get(page.entity) ?? []) {
        const custom = await rule({ page, user: this.user, tenant: this.tenant });
        if (custom) parts.push(custom);
      }
      filter = parts.length === 0 ? null : and(...parts);
    }
    this.rows.set(page.id, filter);
    return filter;
  }

  /** Rejects filters and sorts on fields the caller can't see (C#: EnsureNotProbingHiddenFields). */
  ensureNotProbing(page: PageMetadata, filterKeys: string[], sortFields: string[]): void {
    const hidden = this.fields.get(page.id)?.hidden ?? new Set<string>();
    if (hidden.size === 0) return;
    const isHidden = (name: string) => [...hidden].some(h => h.toLowerCase() === name.toLowerCase());
    for (const key of filterKeys)
      if (isHidden(key.split(".")[0])) throw new CrudValidationError(key, `You can't filter on '${key.split(".")[0]}'.`);
    for (const field of sortFields)
      if (isHidden(field)) throw new CrudValidationError("sort", `You can't sort on '${field}'.`);
  }
}
