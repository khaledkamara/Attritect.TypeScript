/**
 * Page metadata and the startup checks (C#: PageMetadataProvider, PageRegistry, and the CRUD0xx Roslyn analyzers).
 * The C# analyzers report these while you type; here they run when the engine starts, and `npm run check` runs them
 * in CI without starting a server.
 */
import {
  readDeclaration, type Constructor, type FieldOptions, type GridOptions, type LookupOptions, type PageRef,
  type PropertyDeclaration, type RowActionOptions, type SearchOptions, type UniqueOptions, type ValidationRule,
} from "./decorators.js";
import type { Op, PageTenancy, ValueKind } from "./enums.js";
import { PageDefinitionError } from "./errors.js";
import type { CrudEngineOptions } from "./options.js";

export interface PropertyMetadata {
  name: string;
  kind: ValueKind;
  isKey: boolean;
  label: string;
  grid?: GridOptions;
  field?: FieldOptions;
  search?: SearchOptions & { op: Op };
  filters: unknown[];
  unique?: UniqueOptions;
  isServerSet: boolean;
  restriction?: string;
  lookup?: LookupOptions & { page: PageRef };
  rules: ValidationRule[];
  /** Default value on a new model (used to clear server-set and read-only values). */
  defaultValue: unknown;
  /** Declaration order. */
  index: number;
}

export interface SortSpec { field: string; descending: boolean }

export interface AuditMap {
  createdAt?: string; createdBy?: string; modifiedAt?: string; modifiedBy?: string; deletedAt?: string; deletedBy?: string;
}

export interface PageMetadata {
  id: string;
  model: Constructor;
  entity: Constructor;
  table: string;
  title: string;
  itemTitle: string;
  group?: string;
  permission: string;
  apiReadOnly: boolean;
  tenancy: PageTenancy;
  tenantProperty?: string;
  isSoftDelete: boolean;
  softDeleteFlag?: string;
  key: PropertyMetadata;
  properties: PropertyMetadata[];
  defaultSort: SortSpec[];
  lookupText: PropertyMetadata;
  ownRows: boolean;
  scopeBy: { property: string; claimType: string; kind: ValueKind }[];
  rowActions: (RowActionOptions & { id: string })[];
  audit: AuditMap;
  /** Entity property kinds, used to parse claim values and tenant ids. */
  entityKinds: Map<string, ValueKind>;
  /** Finds a property by name, ignoring case (as C# does for query keys). */
  find(name: string): PropertyMetadata | undefined;
}

function kindOf(value: unknown): ValueKind | undefined {
  if (typeof value === "string") return "string";
  if (typeof value === "number" || typeof value === "bigint") return "number";
  if (typeof value === "boolean") return "boolean";
  if (value instanceof Date) return "date";
  return undefined;
}

function instantiate(type: Constructor, code: string, what: string): Record<string, unknown> {
  try {
    return new type() as Record<string, unknown>;
  } catch (error) {
    throw new PageDefinitionError(code, `${what} '${type.name}' needs a constructor that takes no arguments (${String(error)}).`);
  }
}

/** "lengthMeters" -> "Length meters": the default label (C# uses the property name). */
export function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const RESTRICTION_NAME = /^[A-Za-z0-9-]+$/;

/** Builds and checks the metadata of one page model. Cross-page checks (lookups, duplicate ids) are in PageRegistry. */
export function buildPageMetadata(model: Constructor, options: CrudEngineOptions): PageMetadata {
  const declaration = readDeclaration(model);
  const page = declaration?.page;
  if (!declaration || !page) throw new PageDefinitionError("CRUD008", `'${model.name}' isn't a @CrudPage model.`);
  if (!page.entity) throw new PageDefinitionError("CRUD001", `Page '${page.id}' needs an entity: @CrudPage("${page.id}", { entity: ... }).`);

  const modelInstance = instantiate(model, "CRUD009", "Page model");
  const entityInstance = instantiate(page.entity, "CRUD009", "Entity");
  const entityKinds = new Map<string, ValueKind>();
  for (const [name, value] of Object.entries(entityInstance)) {
    const kind = kindOf(value);
    if (kind) entityKinds.set(name, kind);
  }
  const entityHas = (name: string) => Object.prototype.hasOwnProperty.call(entityInstance, name);

  // Every own field of a new model is a page property, decorated or not (C#: every public property).
  const names = Object.keys(modelInstance);
  for (const name of declaration.properties.keys()) if (!names.includes(name)) names.push(name);

  const properties: PropertyMetadata[] = names.map((name, index) => {
    const d: PropertyDeclaration = declaration.properties.get(name) ?? { name, filters: [], rules: [] };
    if (!entityHas(name))
      throw new PageDefinitionError("CRUD003", `Property '${name}': '${page.entity.name}' has no '${name}'. Page properties map to entity properties by name.`);
    const kind = d.valueType ?? kindOf(modelInstance[name]) ?? entityKinds.get(name);
    if (!kind)
      throw new PageDefinitionError("CRUD020", `Property '${name}' of '${model.name}': can't tell its type at runtime. Give it an initial value on the model or the entity, or add @ValueType("number" | "string" | "boolean" | "date").`);
    entityKinds.set(name, entityKinds.get(name) ?? kind);
    if (d.search && (d.search.op === "contains" || d.search.op === "startsWith") && kind !== "string")
      throw new PageDefinitionError("CRUD004", `Property '${name}': ${d.search.op} works on text properties only.`);
    if (d.serverSet && d.field)
      throw new PageDefinitionError("CRUD018", `Property '${name}': a @ServerSet value isn't a form field; remove @Field() and show it with @Grid().`);
    if (d.restricted !== undefined) {
      if (!RESTRICTION_NAME.test(d.restricted))
        throw new PageDefinitionError("CRUD016", `Property '${name}': restriction name '${d.restricted}' may use letters, digits and '-' only.`);
      if (d.key) throw new PageDefinitionError("CRUD016", `Property '${name}': the key can't be restricted.`);
    }
    return {
      name, kind, index,
      isKey: d.key === true,
      label: d.field?.label ?? d.grid?.title ?? humanize(name),
      grid: d.grid, field: d.field, search: d.search, filters: d.filters, unique: d.unique,
      isServerSet: d.serverSet === true, restriction: d.restricted, lookup: d.lookup, rules: d.rules,
      defaultValue: modelInstance[name],
    };
  });

  const marked = properties.filter(p => p.isKey);
  if (marked.length > 1) throw new PageDefinitionError("CRUD002", `Page model '${model.name}' has more than one @Key.`);
  const key = marked[0] ?? properties.find(p => p.name === "id");
  if (!key) throw new PageDefinitionError("CRUD002", `Page model '${model.name}' has no key; add an 'id' property or mark one with @Key.`);
  key.isKey = true;

  const find = (name: string) => properties.find(p => p.name.toLowerCase() === name.toLowerCase());

  // Tenancy (C#: TenantScope.Auto resolves on the tenant property).
  const tenantName = options.tenantProperty;
  const hasTenant = entityHas(tenantName);
  let tenancy: PageTenancy = "none";
  const scope = page.tenancy ?? "auto";
  if (options.multiTenancy) {
    if (scope === "auto") tenancy = hasTenant ? "tenant" : "none";
    else if (scope === "shared") tenancy = "shared";
    else {
      if (!hasTenant)
        throw new PageDefinitionError("CRUD021", `Page '${page.id}' is tenancy '${scope}', but '${page.entity.name}' has no '${tenantName}'.`);
      tenancy = scope;
    }
  } else if (scope !== "auto") {
    throw new PageDefinitionError("CRUD021", `Page '${page.id}' sets tenancy '${scope}', but multi-tenancy isn't turned on (multiTenancy: true).`);
  }
  if (tenancy === "tenant" || tenancy === "sharedWithTenantRows") {
    const tenantProp = find(tenantName);
    if (tenantProp?.field)
      throw new PageDefinitionError("CRUD022", `Page '${page.id}': '${tenantName}' can't be a @Field; the engine sets the tenant.`);
  }

  // Soft delete (C#: DeleteMode, CRUD011).
  const flag = options.softDeleteFlag;
  const hasFlag = entityHas(flag) && typeof entityInstance[flag] === "boolean";
  const mode = page.delete && page.delete !== "auto" ? page.delete : options.defaultDeleteMode;
  if (mode === "soft" && !hasFlag)
    throw new PageDefinitionError("CRUD011", `Page '${page.id}': delete is "soft", but '${page.entity.name}' has no boolean '${flag}'.`);
  const isSoftDelete = mode === "soft" || (mode === "auto" && hasFlag);

  // Audit fields present on the entity.
  const audit: AuditMap = {};
  for (const [slot, name] of Object.entries(options.auditFields) as [keyof AuditMap, string][])
    if (entityHas(name)) audit[slot] = name;

  if (declaration.ownRows && !audit.createdBy)
    throw new PageDefinitionError("CRUD014", `Page '${page.id}': @OwnRows needs '${options.auditFields.createdBy}' on '${page.entity.name}'.`);
  const scopeBy = declaration.scopeBy.map(s => {
    if (!entityHas(s.property))
      throw new PageDefinitionError("CRUD015", `Page '${page.id}': @ScopeBy("${s.property}", ...) needs '${s.property}' on '${page.entity.name}'.`);
    return { ...s, kind: entityKinds.get(s.property) ?? "string" };
  });

  // Default sort (CRUD006).
  const defaultSort: SortSpec[] = (page.defaultSort ?? key.name).split(",").map(part => {
    const [field, dir] = part.trim().split(/\s+/);
    const property = find(field);
    if (!property) throw new PageDefinitionError("CRUD006", `Page '${page.id}': defaultSort field '${field}' isn't a page property.`);
    return { field: property.name, descending: dir?.toLowerCase() === "desc" };
  });

  // Lookup text (CRUD007).
  let lookupText: PropertyMetadata | undefined;
  if (page.lookupText) {
    lookupText = find(page.lookupText);
    if (!lookupText || lookupText.kind !== "string")
      throw new PageDefinitionError("CRUD007", `Page '${page.id}': lookupText '${page.lookupText}' must be a text property.`);
  } else {
    lookupText = find("name") ?? find("title") ?? properties.find(p => p.grid && p.kind === "string") ?? key;
  }

  return {
    id: page.id,
    model, entity: page.entity,
    table: page.table ?? page.entity.name,
    title: page.title ?? page.id,
    itemTitle: page.itemTitle ?? page.title ?? page.id,
    group: page.group,
    permission: page.permission ?? page.id,
    apiReadOnly: page.apiReadOnly === true,
    tenancy,
    tenantProperty: tenancy === "none" ? undefined : hasTenant ? tenantName : undefined,
    isSoftDelete,
    softDeleteFlag: isSoftDelete ? flag : undefined,
    key, properties, defaultSort, lookupText,
    ownRows: declaration.ownRows === true,
    scopeBy,
    rowActions: declaration.rowActions,
    audit, entityKinds, find,
  };
}

/** All pages of an engine (C#: PageRegistry). */
export class PageRegistry {
  private readonly byId = new Map<string, PageMetadata>();
  private readonly byModel = new Map<Function, PageMetadata>();

  constructor(private readonly options: CrudEngineOptions) {}

  add(model: Constructor): PageMetadata {
    const page = buildPageMetadata(model, this.options);
    if (this.byId.has(page.id))
      throw new PageDefinitionError("CRUD010", `Page id '${page.id}' is used by more than one page model.`);
    this.byId.set(page.id, page);
    this.byModel.set(model, page);
    return page;
  }

  /** Cross-page checks, run once every page is added: lookup targets must be pages (CRUD008). */
  verify(): void {
    for (const page of this.byId.values())
      for (const property of page.properties) {
        if (!property.lookup) continue;
        const target = property.lookup.page();
        if (!this.byModel.has(target))
          throw new PageDefinitionError("CRUD008", `Property '${page.id}.${property.name}': '${target?.name}' isn't a registered @CrudPage model.`);
        const targetPage = this.byModel.get(target)!;
        if (targetPage.key.kind !== property.kind)
          throw new PageDefinitionError("CRUD023", `Property '${page.id}.${property.name}' is a ${property.kind}, but '${targetPage.id}' has a ${targetPage.key.kind} key.`);
      }
  }

  get(id: string): PageMetadata | undefined { return this.byId.get(id); }
  getByModel(model: Function): PageMetadata {
    const page = this.byModel.get(model);
    if (!page) throw new Error(`'${model.name}' isn't a registered page.`);
    return page;
  }
  all(): PageMetadata[] { return [...this.byId.values()]; }
}
