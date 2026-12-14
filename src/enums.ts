/** Search operators (C#: Attritect.Abstractions.Op). */
export type Op =
  | "eq" | "notEq" | "contains" | "startsWith"
  | "gt" | "gte" | "lt" | "lte"
  | "between" | "in" | "isNull";

/** How a page relates to tenants (C#: TenantScope). */
export type TenantScope = "auto" | "tenant" | "shared" | "sharedWithTenantRows";

/** The resolved tenancy of a page after "auto" is decided. */
export type PageTenancy = "none" | "tenant" | "shared" | "sharedWithTenantRows";

/** What deleting a row does (C#: DeleteMode). */
export type DeleteMode = "auto" | "hard" | "soft";

/** Actions that permissions are checked for (C#: CrudAction). */
export type CrudAction = "view" | "create" | "update" | "delete" | "restore" | "purge";

/** Form input types (C#: FieldType). */
export type FieldType =
  | "auto" | "text" | "textarea" | "number" | "date" | "datetime" | "checkbox" | "select" | "hidden";

/** Case handling for text comparisons (C#: TextCase). */
export type TextCase = "default" | "sensitive" | "insensitive";

/** Text normalization before comparing (C#: TextNormalization). */
export type TextNormalization = "default" | "none" | "arabic";

/**
 * The runtime kind of a property. C# reads it from the property's CLR type; TypeScript erases types,
 * so the engine infers it from the initial value or from @valueType(...).
 */
export type ValueKind = "string" | "number" | "boolean" | "date";

/** Which rows a query sees with respect to soft delete. */
export type RowState = "active" | "deleted" | "any";
