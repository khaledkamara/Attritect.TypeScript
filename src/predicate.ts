/**
 * A store-agnostic filter tree. C# builds LINQ expression trees that EF Core turns into SQL; TypeScript has no
 * expression trees, so the engine builds this small tree instead and each store translates it (the in-memory store
 * evaluates it, `toSql` turns it into a parameterized WHERE clause). The engine never filters rows itself.
 */
export type CompareOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "startsWith" | "in" | "isNull";

export type Predicate =
  | { kind: "true" }
  | { kind: "false" }
  | { kind: "and"; items: Predicate[] }
  | { kind: "or"; items: Predicate[] }
  | { kind: "not"; item: Predicate }
  | {
      kind: "compare";
      field: string;
      op: CompareOp;
      value: unknown;
      /** Compare lower-cased text. */
      ignoreCase?: boolean;
      /** Normalize Arabic letters and drop diacritics on both sides. */
      arabic?: boolean;
    };

export const TRUE: Predicate = { kind: "true" };
export const FALSE: Predicate = { kind: "false" };

export function compare(field: string, op: CompareOp, value: unknown, extra: { ignoreCase?: boolean; arabic?: boolean } = {}): Predicate {
  return { kind: "compare", field, op, value, ...extra };
}

/** ANDs predicates, dropping "true" and short-circuiting on "false". */
export function and(...items: (Predicate | null | undefined)[]): Predicate {
  const kept: Predicate[] = [];
  for (const item of items) {
    if (!item || item.kind === "true") continue;
    if (item.kind === "false") return FALSE;
    if (item.kind === "and") kept.push(...item.items); else kept.push(item);
  }
  return kept.length === 0 ? TRUE : kept.length === 1 ? kept[0] : { kind: "and", items: kept };
}

/** ORs predicates, dropping "false" and short-circuiting on "true". */
export function or(...items: (Predicate | null | undefined)[]): Predicate {
  const kept: Predicate[] = [];
  for (const item of items) {
    if (!item || item.kind === "false") continue;
    if (item.kind === "true") return TRUE;
    if (item.kind === "or") kept.push(...item.items); else kept.push(item);
  }
  return kept.length === 0 ? FALSE : kept.length === 1 ? kept[0] : { kind: "or", items: kept };
}

/**
 * Arabic normalization (C#: TextNormalization.Arabic): alef forms (أ إ آ ٱ) match ا, ة matches ه, ى matches ي,
 * and diacritics (tashkeel) and tatweel are ignored.
 */
export function normalizeArabic(text: string): string {
  return text
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");
}

function prepare(value: unknown, p: { ignoreCase?: boolean; arabic?: boolean }): unknown {
  if (typeof value !== "string") return value instanceof Date ? value.getTime() : value;
  let text = value;
  if (p.arabic) text = normalizeArabic(text);
  if (p.ignoreCase) text = text.toLowerCase();
  return text;
}

/** Evaluates a predicate against one row. Used by the in-memory store and for row-scope checks on new rows. */
export function evaluate(predicate: Predicate, row: Record<string, unknown>): boolean {
  switch (predicate.kind) {
    case "true": return true;
    case "false": return false;
    case "and": return predicate.items.every(p => evaluate(p, row));
    case "or": return predicate.items.some(p => evaluate(p, row));
    case "not": return !evaluate(predicate.item, row);
    case "compare": {
      const raw = row[predicate.field];
      if (predicate.op === "isNull") return (raw === null || raw === undefined) === predicate.value;
      const left = prepare(raw, predicate);
      if (predicate.op === "in")
        return (predicate.value as unknown[]).some(v => prepare(v, predicate) === left);
      const right = prepare(predicate.value, predicate);
      if (predicate.op === "eq") return left === right || (left == null && right == null);
      if (predicate.op === "ne") return !(left === right || (left == null && right == null));
      if (left === null || left === undefined) return false; // SQL: NULL compares as unknown
      switch (predicate.op) {
        case "contains": return String(left).includes(String(right));
        case "startsWith": return String(left).startsWith(String(right));
        case "gt": return (left as number) > (right as number);
        case "gte": return (left as number) >= (right as number);
        case "lt": return (left as number) < (right as number);
        case "lte": return (left as number) <= (right as number);
      }
    }
  }
  return false;
}
