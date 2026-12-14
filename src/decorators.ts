/**
 * The page model attributes, as TypeScript standard (TC39) decorators.
 *
 * C#: [CrudPage], [Key], [Grid], [Field], [Search], [Filter], [Unique], [ServerSet], [Lookup],
 * [RowAction], [Restricted], [OwnRows], [ScopeBy] and the DataAnnotations rules ([Required], [MaxLength], ...).
 *
 * Decorators run once, when the class is defined, and only record what they were given in the class's
 * decorator metadata (Symbol.metadata). The engine reads that record when the page is registered.
 */
import type { DeleteMode, FieldType, Op, TenantScope, TextCase, TextNormalization, ValueKind } from "./enums.js";

// Node 20-22 have no Symbol.metadata yet; TypeScript's emitted code only fills decorator metadata when it exists.
// This must run before any decorated class is defined, which importing this module guarantees.
(Symbol as { metadata?: symbol }).metadata ??= Symbol.for("Symbol.metadata");

/** A class that can be created with no arguments (page models and entities). */
export type Constructor<T = object> = new () => T;

/** A thunk that returns a page model class. Used by @lookup so pages can refer to pages declared later. */
export type PageRef = () => Constructor;

export interface CrudPageOptions {
  /** The persisted entity class this page reads and writes. Required (CRUD001). */
  entity: Constructor;
  /** Store table/collection name. Defaults to the entity class name. */
  table?: string;
  /** Plural title, e.g. "Pools". Defaults to the page id. */
  title?: string;
  /** Singular title, e.g. "Pool". Defaults to the title. */
  itemTitle?: string;
  /** Menu group / breadcrumb parent. */
  group?: string;
  /** Permission prefix. Defaults to the page id. */
  permission?: string;
  /** Default sort, e.g. "name" or "name desc". Defaults to the key. */
  defaultSort?: string;
  /** The text shown when other pages look this page up. Defaults to name, then title, then the first text column. */
  lookupText?: string;
  /** How the page relates to tenants. Default "auto". */
  tenancy?: TenantScope;
  /** Hard or soft delete. Default "auto": soft when the entity has the soft-delete flag. */
  delete?: DeleteMode;
  /** The HTTP API only reads this page; writes answer 403 for everyone. Your own code can still write. */
  apiReadOnly?: boolean;
}

export interface GridOptions { title?: string; order?: number; sortable?: boolean; format?: string }
export interface FieldOptions { label?: string; type?: FieldType; order?: number; placeholder?: string }
export interface SearchOptions { label?: string; case?: TextCase; normalization?: TextNormalization }
export interface UniqueOptions { perTenant?: boolean; within?: string }
export interface LookupOptions { preload?: boolean }
export interface RowActionOptions { label?: string; icon?: string; navigate?: string; enabledBy?: string }

export type RuleKind = "required" | "maxLength" | "minLength" | "range" | "safeText" | "pattern" | "email";
export interface ValidationRule { kind: RuleKind; args: unknown[]; message?: string }

/** What the decorators recorded for one property. */
export interface PropertyDeclaration {
  name: string;
  key?: boolean;
  grid?: GridOptions;
  field?: FieldOptions;
  search?: SearchOptions & { op: Op };
  filters: unknown[];
  unique?: UniqueOptions;
  serverSet?: boolean;
  restricted?: string;
  lookup?: LookupOptions & { page: PageRef };
  valueType?: ValueKind;
  rules: ValidationRule[];
}

/** What the decorators recorded for one class. */
export interface ClassDeclaration {
  page?: CrudPageOptions & { id: string };
  ownRows?: boolean;
  scopeBy: { property: string; claimType: string }[];
  rowActions: (RowActionOptions & { id: string })[];
  properties: Map<string, PropertyDeclaration>;
}

const DECLARATION = Symbol("attritect.declaration");

function declarationOf(metadata: DecoratorMetadataObject): ClassDeclaration {
  if (!Object.prototype.hasOwnProperty.call(metadata, DECLARATION)) {
    metadata[DECLARATION] = { scopeBy: [], rowActions: [], properties: new Map() } satisfies ClassDeclaration;
  }
  return metadata[DECLARATION] as ClassDeclaration;
}

function propertyOf(context: ClassFieldDecoratorContext): PropertyDeclaration {
  if (context.static || context.private || typeof context.name !== "string")
    throw new Error("Page model decorators go on public instance fields with string names.");
  const declaration = declarationOf(context.metadata);
  let property = declaration.properties.get(context.name);
  if (!property) {
    property = { name: context.name, filters: [], rules: [] };
    declaration.properties.set(context.name, property);
  }
  return property;
}

/** Reads what the decorators recorded on a class, or undefined when it has none. */
export function readDeclaration(target: Function): ClassDeclaration | undefined {
  const metadata = (target as { [Symbol.metadata]?: DecoratorMetadataObject })[Symbol.metadata];
  if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, DECLARATION)) return undefined;
  return metadata[DECLARATION] as ClassDeclaration;
}

type FieldDecorator = (value: undefined, context: ClassFieldDecoratorContext) => void;
type ClassDecorator = (value: Function, context: ClassDecoratorContext) => void;

function onField(apply: (property: PropertyDeclaration) => void): FieldDecorator {
  return (_value, context) => apply(propertyOf(context));
}

// ------------------------------------------------------------------ class decorators

/** Marks a class as a page model. C#: [CrudPage("pools", Entity = typeof(Pool))]. */
export function CrudPage(id: string, options: CrudPageOptions): ClassDecorator {
  return (_value, context) => {
    declarationOf(context.metadata).page = { ...options, id };
  };
}

/** Users see and change only the rows they created, unless they have crud:{page}:all. C#: [OwnRows]. */
export const OwnRows: ClassDecorator = (_value, context) => {
  declarationOf(context.metadata).ownRows = true;
};

/** Users see and change only rows whose property is one of their claim values. C#: [ScopeBy]. */
export function ScopeBy(property: string, claimType: string): ClassDecorator {
  return (_value, context) => {
    declarationOf(context.metadata).scopeBy.push({ property, claimType });
  };
}

/** An extra action on each row, described in the schema. C#: [RowAction]. */
export function RowAction(id: string, options: RowActionOptions = {}): ClassDecorator {
  return (_value, context) => {
    declarationOf(context.metadata).rowActions.push({ ...options, id });
  };
}

// ------------------------------------------------------------------ property decorators

/** The page's key. A property named "id" is the key when nothing is marked. C#: [Key]. */
export const Key: FieldDecorator = onField(p => { p.key = true; });

/** A list column. C#: [Grid]. */
export const Grid = (options: GridOptions = {}): FieldDecorator => onField(p => { p.grid = options; });

/** A form field. Only fields are written to the entity, which prevents over-posting. C#: [Field]. */
export const Field = (options: FieldOptions = {}): FieldDecorator => onField(p => { p.field = options; });

/** Searchable with an operator; filter values arrive as f.{name}. C#: [Search(Op.Contains)]. */
export const Search = (op: Op = "eq", options: SearchOptions = {}): FieldDecorator =>
  onField(p => { p.search = { ...options, op }; });

/** A fixed filter always applied (property equals value). Several on one property are ORed. C#: [Filter]. */
export const Filter = (value: unknown): FieldDecorator => onField(p => { p.filters.push(value); });

/** Unique within the page's table (per tenant by default). C#: [Unique]. */
export const Unique = (options: UniqueOptions = {}): FieldDecorator => onField(p => { p.unique = options; });

/** Only the server sets it (page events); whatever callers send is ignored. C#: [ServerSet]. */
export const ServerSet: FieldDecorator = onField(p => { p.serverSet = true; });

/** A sensitive property: seeing needs crud:{page}:{name}:view, changing crud:{page}:{name}:edit. C#: [Restricted]. */
export const Restricted = (name: string): FieldDecorator => onField(p => { p.restricted = name; });

/** A foreign key chosen from another page; must be a row the caller can see there. C#: [Lookup(typeof(CityModel))]. */
export const Lookup = (page: PageRef, options: LookupOptions = {}): FieldDecorator =>
  onField(p => { p.lookup = { ...options, page }; });

/**
 * States the runtime kind of a property. TypeScript has no runtime types, so the engine reads the kind from the
 * initial value (on the model, then on the entity); use this when neither has one, e.g. a nullable number.
 * No C# equivalent: C# reads the CLR type.
 */
export const ValueType = (kind: ValueKind): FieldDecorator => onField(p => { p.valueType = kind; });

// ------------------------------------------------------------------ validation rules (C# DataAnnotations)

const rule = (kind: RuleKind, args: unknown[], message?: string): FieldDecorator =>
  onField(p => { p.rules.push({ kind, args, message }); });

export const Required = (message?: string): FieldDecorator => rule("required", [], message);
export const MaxLength = (length: number, message?: string): FieldDecorator => rule("maxLength", [length], message);
export const MinLength = (length: number, message?: string): FieldDecorator => rule("minLength", [length], message);
export const Range = (min: number, max: number, message?: string): FieldDecorator => rule("range", [min, max], message);
export const Pattern = (regex: RegExp, message?: string): FieldDecorator => rule("pattern", [regex], message);
export const Email = (message?: string): FieldDecorator => rule("email", [], message);
/** Text up to maxLength characters with no angle brackets. C#: [SafeText(100)]. */
export const SafeText = (maxLength: number, message?: string): FieldDecorator => rule("safeText", [maxLength], message);
