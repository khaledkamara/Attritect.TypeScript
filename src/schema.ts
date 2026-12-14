/** The JSON page schema any UI can render (C#: PageSchema, PageSchemaBuilder). */
import type { FieldType } from "./enums.js";
import type { PageMetadata, PropertyMetadata } from "./metadata.js";
import { isRequired, maxLengthOf, patternOf } from "./validation.js";

export interface LookupItem { value: unknown; text: string }

export interface PageSchema {
  schemaVersion: 1;
  page: string;
  title: string;
  itemTitle: string;
  group?: string;
  key: string;
  permissions: { view: boolean; create: boolean; update: boolean; delete: boolean; restore: boolean; purge: boolean };
  softDelete: boolean;
  columns: { name: string; title: string; type: string; sortable: boolean; format?: string }[];
  search: { name: string; label: string; op: string; input: string; type: string; ignoreCase?: boolean }[];
  fields: {
    name: string; label: string; input: string; type: string; required: boolean; maxLength?: number; pattern?: string;
    unique: boolean; placeholder?: string; readOnly: boolean; default?: unknown; lookup?: { page: string; options?: LookupItem[] };
  }[];
  rowActions: { id: string; label?: string; icon?: string; navigate?: string; enabledBy?: string }[];
  defaultSort: { name: string; dir: "asc" | "desc" }[];
}

function inputOf(p: PropertyMetadata, explicit?: FieldType): string {
  if (explicit && explicit !== "auto") return explicit;
  if (p.lookup) return "select";
  switch (p.kind) {
    case "number": return "number";
    case "boolean": return "checkbox";
    case "date": return "date";
    default: return "text";
  }
}

const byOrder = (order: (p: PropertyMetadata) => number) => (a: PropertyMetadata, b: PropertyMetadata) =>
  order(a) - order(b) || a.index - b.index;

export function buildSchema(page: PageMetadata, ctx: {
  hidden: Set<string>;
  readOnly: Set<string>;
  permissions: PageSchema["permissions"];
  lookupPage: (p: PropertyMetadata) => string;
  lookupOptions: Map<string, LookupItem[] | undefined>;
  caseInsensitive: boolean;
}): PageSchema {
  const visible = page.properties.filter(p => !ctx.hidden.has(p.name));
  return {
    schemaVersion: 1,
    page: page.id,
    title: page.title,
    itemTitle: page.itemTitle,
    group: page.group,
    key: page.key.name,
    permissions: ctx.permissions,
    softDelete: page.isSoftDelete,
    columns: visible.filter(p => p.grid).sort(byOrder(p => p.grid!.order ?? 0)).map(p => ({
      name: p.name, title: p.grid!.title ?? p.label, type: p.kind, sortable: p.grid!.sortable === true || p.isKey,
      format: p.grid!.format,
    })),
    search: visible.filter(p => p.search).map(p => ({
      name: p.name, label: p.search!.label ?? p.label, op: p.search!.op, input: inputOf(p), type: p.kind,
      ignoreCase: p.kind === "string"
        ? p.search!.case === "insensitive" || ((p.search!.case ?? "default") === "default" && ctx.caseInsensitive)
        : undefined,
    })),
    fields: visible.filter(p => p.field).sort(byOrder(p => p.field!.order ?? 0)).map(p => ({
      name: p.name, label: p.label, input: inputOf(p, p.field!.type), type: p.kind, required: isRequired(p),
      maxLength: maxLengthOf(p), pattern: patternOf(p), unique: !!p.unique, placeholder: p.field!.placeholder,
      readOnly: ctx.readOnly.has(p.name),
      default: p.defaultValue instanceof Date ? p.defaultValue.toISOString() : p.defaultValue ?? undefined,
      lookup: p.lookup ? { page: ctx.lookupPage(p), options: ctx.lookupOptions.get(p.name) } : undefined,
    })),
    rowActions: page.rowActions.map(a => ({ id: a.id, label: a.label ?? a.id, icon: a.icon, navigate: a.navigate, enabledBy: a.enabledBy })),
    defaultSort: page.defaultSort.map(s => ({ name: s.field, dir: s.descending ? "desc" : "asc" })),
  };
}
