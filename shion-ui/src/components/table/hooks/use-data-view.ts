import { type ReactNode, useState } from 'react';
import type { SortDir, SortState } from '@/components/table/data-table';
import { type ColumnSettings, type ColumnSpec, useColumnSettings } from './use-column-settings';

interface FacetOption {
  value: string;
  label: string;
  /** Richer rendering for menus and group headers (e.g. a status dot). */
  render?: ReactNode;
}

/** Column of a management table: layout, cell, and how it sorts, filters and groups. */
export interface DataColumn<T, Id extends string = string> extends ColumnSpec<Id> {
  /** Fixed width in px. Leave out for the one column that fills the remaining width. */
  width?: number;
  /** Header tooltip. */
  title?: string;
  /** Sort value; columns without one can't be sorted. Empty values sort last. */
  sortValue?: (row: T) => string | number | null | undefined;
  /** Direction when first sorted by this column (time columns read newest first). */
  defaultDir?: SortDir;
  /** Fixed set of values: enables the Filter and Group menus for this column. */
  facet?: {
    options: FacetOption[];
    value: (row: T) => string;
  };
  cell: (row: T) => ReactNode;
}
interface RowGroup<T> {
  key: string;
  label: ReactNode;
  collapsed: boolean;
  rows: T[];
}
interface Options<T, Id extends string> {
  rows: readonly T[];
  columns: readonly DataColumn<T, Id>[];
  /** Key for remembering column order and visibility. */
  storageKey: string;
  /** Text matched by the search box. */
  searchText: (row: T) => string;
  defaultSort: SortState<Id>;
  /** Extra predicate applied before search and filters (e.g. the selected tab). */
  scope?: (row: T) => boolean;
  /** Facet column to group by initially; the Group menu can still change it. */
  defaultGroup?: Id | null;
}
export interface TableView<T, Id extends string> {
  columns: readonly DataColumn<T, Id>[];
  /** Visible columns in display order, the pinned one first. */
  visibleColumns: DataColumn<T, Id>[];
  fields: ColumnSettings<Id>;
  query: string;
  setQuery: (query: string) => void;
  filters: Partial<Record<Id, string[]>>;
  toggleFilter: (column: Id, value: string) => void;
  clearFilters: () => void;
  activeFilterCount: number;
  sort: SortState<Id>;
  setSort: (sort: SortState<Id>) => void;
  /** Header click: flip the direction, or sort by a new column in its default direction. */
  toggleSort: (column: Id) => void;
  group: Id | null;
  setGroup: (column: Id | null) => void;
  toggleCollapsed: (key: string) => void;
  /** Rows after scope, search and filters, sorted. */
  rows: T[];
  /** `rows` split by the group column (one unlabelled group when not grouping). */
  groups: RowGroup<T>[];
  /** Rows in expanded groups, in display order (for keyboard movement). */
  flat: T[];
  /** Search or filters narrow the rows. */
  narrowed: boolean;
  clearNarrowing: () => void;
}
function compareValues(a: string | number | null | undefined, b: string | number | null | undefined) {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return Number(emptyA) - Number(emptyB);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'zh-CN', {
    numeric: true,
  });
}

/**
 * Search, facet filters, sorting, grouping and column settings for a
 * management table. Rendering lives in `components/table/management-table`.
 */
export function useDataView<T, Id extends string>({
  rows: source,
  columns,
  storageKey,
  searchText,
  defaultSort,
  scope,
  defaultGroup = null,
}: Options<T, Id>): TableView<T, Id> {
  const fields = useColumnSettings(storageKey, columns);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Partial<Record<Id, string[]>>>({});
  const [sort, setSort] = useState<SortState<Id>>(defaultSort);
  const [group, setGroup] = useState<Id | null>(defaultGroup);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const byId = new Map(columns.map((c) => [c.id, c]));
  const visibleColumns = fields.visible.map((c) => byId.get(c.id)).filter((c): c is DataColumn<T, Id> => Boolean(c));
  const toggleFilter = (column: Id, value: string) => {
    setFilters((prev) => {
      const current = prev[column] ?? [];
      const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
      return {
        ...prev,
        [column]: next,
      };
    });
  };
  const clearFilters = () => setFilters({});
  const toggleSort = (column: Id) =>
    setSort((s) =>
      s.key === column
        ? {
            key: column,
            dir: s.dir === 'desc' ? 'asc' : 'desc',
          }
        : {
            key: column,
            dir: byId.get(column)?.defaultDir ?? 'asc',
          },
    );
  const toggleCollapsed = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const activeFilterCount = Object.values<string[] | undefined>(filters).reduce((n, v) => n + (v?.length ?? 0), 0);
  const rows = (() => {
    const q = query.trim().toLowerCase();
    const active = (Object.entries(filters) as [Id, string[] | undefined][]).filter(([, v]) => v?.length);
    const list = source.filter((row) => {
      if (scope && !scope(row)) return false;
      for (const [id, values] of active) {
        const facet = byId.get(id)?.facet;
        if (facet && !values?.includes(facet.value(row))) return false;
      }
      return !q || searchText(row).toLowerCase().includes(q);
    });
    const value = byId.get(sort.key)?.sortValue;
    if (value) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        const va = value(a);
        const vb = value(b);
        const emptyA = va === null || va === undefined || va === '';
        const emptyB = vb === null || vb === undefined || vb === '';
        // Empty values stay at the bottom in both directions.
        if (emptyA || emptyB) return compareValues(va, vb);
        return compareValues(va, vb) * dir;
      });
    }
    return list;
  })();
  const groups = (() => {
    const facet = group ? byId.get(group)?.facet : undefined;
    if (!group || !facet)
      return [
        {
          key: 'all',
          label: null,
          collapsed: false,
          rows,
        },
      ];
    return facet.options
      .map((option) => ({
        key: option.value,
        label: option.render ?? option.label,
        collapsed: collapsed.has(option.value),
        rows: rows.filter((row) => facet.value(row) === option.value),
      }))
      .filter((g) => g.rows.length > 0);
  })() as RowGroup<T>[];
  const flat = groups.flatMap((g) => (g.collapsed ? [] : g.rows));
  const narrowed = activeFilterCount > 0 || query.trim() !== '';
  const clearNarrowing = () => {
    setQuery('');
    setFilters({});
  };
  return {
    columns,
    visibleColumns,
    fields,
    query,
    setQuery,
    filters,
    toggleFilter,
    clearFilters,
    activeFilterCount,
    sort,
    setSort,
    toggleSort,
    group,
    setGroup,
    toggleCollapsed,
    rows,
    groups,
    flat,
    narrowed,
    clearNarrowing,
  };
}
