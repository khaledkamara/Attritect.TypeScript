/** Paging, sorting and f.* filters (C#: PageQuery, SortSpec, PagedResult). */
export interface PageQuery {
  page?: number;
  size?: number;
  sort?: { field: string; descending?: boolean }[];
  /** Filter values by key: "name", "lengthMeters.from", "lengthMeters.to", ... (the HTTP f. prefix removed). */
  filters?: Record<string, string>;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}

/** Reads ?page=&size=&sort=name:asc,id:desc&f.name=... (C#: CrudController.ReadQuery). */
export function parsePageQuery(params: URLSearchParams): PageQuery {
  const filters: Record<string, string> = {};
  for (const [key, value] of params) if (key.toLowerCase().startsWith("f.") && key.length > 2) filters[key.slice(2)] = value;
  const sort = (params.get("sort") ?? "")
    .split(",").map(s => s.trim()).filter(Boolean)
    .map(s => {
      const [field, dir] = s.split(":").map(x => x.trim());
      return { field, descending: dir?.toLowerCase() === "desc" };
    });
  const number = (name: string) => {
    const raw = params.get(name);
    if (raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isInteger(n) ? n : NaN;
  };
  return { page: number("page"), size: number("size"), sort, filters };
}
