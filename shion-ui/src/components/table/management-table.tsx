import {
  ArrowDownNarrowWideIcon as ArrowDownNarrowWide,
  AlertCircleIcon as CircleAlert,
  Layout3ColumnIcon as Columns3,
  InboxIcon as Inbox,
  Layers01Icon as Layers,
  ListFilterIcon as ListFilter,
  RotateCwIcon as RotateCw,
  SearchRemoveIcon as SearchRemove,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { Fragment, type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { EmptyState } from '@/components/feedback/notice';
import type { DataColumn, TableView } from '@/components/table/hooks/use-data-view';
import type { RowSelection } from '@/components/table/hooks/use-row-selection';
import { Button } from '@/components/ui/button';
import { Kbd, Keys } from '@/components/ui/kbd';
import { Menu, type MenuEntry } from '@/components/ui/menu';
import { useScrolled } from '@/hooks/use-scrolled';
import { cn } from '@/lib/utils';
import { ColumnSettings } from './column-settings';
import {
  ActiveBar,
  ariaSort,
  GroupToggle,
  gridTableStyle,
  LoadingRows,
  RowActionsCell,
  RowMark,
  rowClass,
  SelectAllCheckbox,
  SelectAvatar,
  SortHeader,
  TableMessageRow,
  tableCell,
} from './data-table';
import { type ActiveFilter, ActiveFilters, TableSearch, toolbarChipClass } from './table-toolbar';

/* ---------------------------------------------------------------------------
 * Toolbar: search, facet filters, sort, group, fields — all wired to a TableView.
 * ------------------------------------------------------------------------- */

interface DataViewToolbarProps<T, Id extends string> {
  view: TableView<T, Id>;
  searchLabel: string;
  searchPlaceholder: string;
  searchRef?: RefObject<HTMLInputElement | null>;
  /** Group and field menus only apply to tables; card layouts turn them off. */
  grouping?: boolean;
  fields?: boolean;
  /** Trailing controls, e.g. a refresh button. */
  children?: ReactNode;
}

const countBadge = (n: number) => (n ? <span className="text-11 text-fg-3 tnum">{n}</span> : undefined);

export function DataViewToolbar<T, Id extends string>({
  view,
  searchLabel,
  searchPlaceholder,
  searchRef,
  grouping = true,
  fields = true,
  children,
}: DataViewToolbarProps<T, Id>) {
  const faceted = view.columns.filter((c) => c.facet);
  const sortable = view.columns.filter((c) => c.sortValue);
  const sortColumn = view.columns.find((c) => c.id === view.sort.key);
  const timeLike = sortColumn?.defaultDir === 'desc';

  const filterEntries: MenuEntry[] = [
    ...faceted.map<MenuEntry>((c) => ({
      id: `filter-${c.id}`,
      label: c.label,
      trailing: countBadge(view.filters[c.id]?.length ?? 0),
      children: (c.facet?.options ?? []).map((o) => ({
        id: `filter-${c.id}-${o.value}`,
        label: o.render ?? o.label,
        checked: view.filters[c.id]?.includes(o.value) ?? false,
        onSelect: () => view.toggleFilter(c.id, o.value),
      })),
    })),
    ...(view.activeFilterCount
      ? ([
          { type: 'separator' },
          {
            id: 'clear',
            label: '清除筛选',
            icon: <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.5} />,
            onSelect: view.clearFilters,
          },
        ] as MenuEntry[])
      : []),
  ];

  const sortEntries: MenuEntry[] = [
    { type: 'label', label: '排序方式' },
    ...sortable.map<MenuEntry>((c) => ({
      id: `sort-${c.id}`,
      label: c.label,
      checked: view.sort.key === c.id,
      onSelect: () => view.setSort({ key: c.id, dir: c.defaultDir ?? 'asc' }),
    })),
    { type: 'separator' },
    {
      id: 'dir-desc',
      label: timeLike ? '最新在前' : '降序',
      checked: view.sort.dir === 'desc',
      onSelect: () => view.setSort({ ...view.sort, dir: 'desc' }),
    },
    {
      id: 'dir-asc',
      label: timeLike ? '最早在前' : '升序',
      checked: view.sort.dir === 'asc',
      onSelect: () => view.setSort({ ...view.sort, dir: 'asc' }),
    },
  ];

  const groupEntries: MenuEntry[] = [
    { type: 'label', label: '分组方式' },
    { id: 'group-none', label: '无', checked: view.group === null, onSelect: () => view.setGroup(null) },
    ...faceted.map<MenuEntry>((c) => ({
      id: `group-${c.id}`,
      label: c.label,
      checked: view.group === c.id,
      onSelect: () => view.setGroup(c.id),
    })),
  ];

  const chips: ActiveFilter[] = faceted.flatMap((c) =>
    (view.filters[c.id] ?? []).map((value) => ({
      key: `${c.id}-${value}`,
      label: (
        <>
          {c.label} <span className="text-fg">{c.facet?.options.find((o) => o.value === value)?.label ?? value}</span>
        </>
      ),
      clear: () => view.toggleFilter(c.id, value),
    })),
  );

  const groupLabel = view.group ? view.columns.find((c) => c.id === view.group)?.label : '无';

  return (
    <div className="flex h-12 items-center gap-2 px-6 max-md:px-3">
      <TableSearch
        inputRef={searchRef}
        value={view.query}
        onChange={view.setQuery}
        label={searchLabel}
        placeholder={searchPlaceholder}
        clearLabel="清除搜索"
      />
      {faceted.length > 0 && (
        <Menu
          entries={filterEntries}
          width={184}
          trigger={
            <button type="button" className={cn(toolbarChipClass, view.activeFilterCount && 'bg-selected')}>
              <HugeiconsIcon aria-hidden="true" icon={ListFilter} className="size-3.5 text-fg-3" strokeWidth={1.75} />
              <span className="font-medium text-fg">筛选</span>
              {view.activeFilterCount > 0 && <span className="text-fg-2 tnum">{view.activeFilterCount}</span>}
            </button>
          }
        />
      )}
      <ActiveFilters filters={chips} removeLabel="移除筛选" />
      {sortable.length > 0 && (
        <Menu
          entries={sortEntries}
          align="end"
          width={184}
          trigger={
            <button type="button" className={toolbarChipClass}>
              <HugeiconsIcon
                aria-hidden="true"
                icon={ArrowDownNarrowWide}
                className="size-3.5 text-fg-3"
                strokeWidth={1.75}
              />
              <span className="text-fg-3 max-md:hidden">排序</span>
              <span className="font-medium text-fg">{sortColumn?.label}</span>
            </button>
          }
        />
      )}
      {grouping && faceted.length > 0 && (
        <Menu
          entries={groupEntries}
          align="end"
          width={160}
          trigger={
            <button type="button" className={toolbarChipClass}>
              <HugeiconsIcon aria-hidden="true" icon={Layers} className="size-3.5 text-fg-3" strokeWidth={1.75} />
              <span className="text-fg-3 max-md:hidden">分组</span>
              <span className="font-medium text-fg">{groupLabel}</span>
            </button>
          }
        />
      )}
      {fields && (
        <ColumnSettings
          settings={view.fields}
          trigger={
            <button
              type="button"
              aria-label="字段"
              className={cn(toolbarChipClass, !view.fields.isDefault && 'bg-selected')}
            >
              <HugeiconsIcon aria-hidden="true" icon={Columns3} className="size-3.5 text-fg-3" strokeWidth={1.75} />
              <span className="font-medium text-fg max-md:hidden">字段</span>
              {view.fields.hiddenCount > 0 && (
                <span className="text-fg-2 tnum max-md:hidden">
                  {view.visibleColumns.length}/{view.columns.length}
                </span>
              )}
            </button>
          }
        />
      )}
      {children && (
        <>
          <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
          {children}
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Table
 * ------------------------------------------------------------------------- */

export type TableState =
  { kind: 'ready' } | { kind: 'loading' } | { kind: 'error'; message: string; onRetry: () => void; retrying?: boolean };

interface ManagementTableProps<T, Id extends string> {
  view: TableView<T, Id>;
  /** Caption and selection noun, e.g. "订阅". */
  label: string;
  rowId: (row: T) => string;
  /** Accessible name of a row. */
  rowLabel: (row: T) => string;
  /** Mark shown before the first column; becomes the selection checkbox on hover. */
  rowMark: (row: T) => ReactNode;
  state: TableState;
  /** Shown when there are no rows at all; `icon` defaults to an inbox. */
  empty: { icon?: IconSvgElement; title: string; description?: string; action?: ReactNode };
  activeId: string | null;
  onActivate: (id: string) => void;
  onOpen: (row: T) => void;
  /** Row actions, faded in on hover / focus. */
  actions?: (row: T) => ReactNode;
  /** Multi-select state; omit to turn off row checkboxes and bulk selection for this table. */
  selection?: RowSelection;
  /** Left side of the footer, e.g. totals. */
  summary: ReactNode;
  /** Total rows before scope/search/filters (to tell "empty" from "no match"). */
  sourceCount: number;
  /** Clears search, filters and scope. */
  onClearNarrowing: () => void;
  /**
   * Fit the container width instead of scrolling sideways: fixed column widths become proportional
   * shares (the flexible column keeps a 220px share), and cell content truncates as columns narrow.
   */
  fit?: boolean;
}

export function ManagementTable<T, Id extends string>({
  view,
  label,
  rowId,
  rowLabel,
  rowMark,
  state,
  empty,
  activeId,
  onActivate,
  onOpen,
  actions,
  selection,
  summary,
  sourceCount,
  onClearNarrowing,
  fit = false,
}: ManagementTableProps<T, Id>) {
  const portRef = useRef<HTMLDivElement>(null);
  const { x: scrolledX } = useScrolled(portRef);

  // Keep the active row in view when navigating with the keyboard.
  useEffect(() => {
    if (!activeId) return;
    portRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({
      block: 'nearest',
    });
  }, [activeId]);

  const columns = view.visibleColumns;
  const [first, ...rest] = columns as [DataColumn<T, Id>, ...DataColumn<T, Id>[]];
  const lastId = columns.at(-1)?.id;
  const edge = (id: Id) => (id === lastId && id !== first?.id ? 'pr-6' : undefined);
  const hasFlex = columns.some((c) => c.width === undefined);
  const tableStyle = fit
    ? { width: '100%' }
    : gridTableStyle(
        columns.map((c) => c.width ?? 0),
        hasFlex ? 220 : undefined,
      );
  const shareTotal = columns.reduce((n, c) => n + (c.width ?? 0), 0) + (hasFlex ? 220 : 0);
  const colWidth = (width: number | undefined) =>
    !width ? undefined : fit ? `${((width / shareTotal) * 100).toFixed(3)}%` : width;
  const colSpan = columns.length + 1;
  const groupLead = Math.min(2, columns.length);
  const shown = view.rows.length;

  let body: ReactNode;
  if (state.kind === 'loading') {
    body = <LoadingRows columns={columns.length} />;
  } else if (state.kind === 'error') {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          tone="danger"
          icon={CircleAlert}
          title={`${label}加载失败`}
          description={state.message}
          action={
            <Button variant="outline" disabled={state.retrying} onClick={state.onRetry}>
              <HugeiconsIcon
                aria-hidden="true"
                icon={RotateCw}
                strokeWidth={1.5}
                className={cn(state.retrying && 'animate-spin')}
              />
              {state.retrying ? '重试中…' : '重试'}
            </Button>
          }
        />
      </TableMessageRow>
    );
  } else if (sourceCount === 0) {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          icon={empty.icon ?? Inbox}
          title={empty.title}
          description={empty.description}
          action={empty.action}
        />
      </TableMessageRow>
    );
  } else if (shown === 0) {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          icon={SearchRemove}
          title={`没有符合条件的${label}`}
          description="换个关键词，或清除当前的搜索和筛选。"
          action={
            <Button variant="outline" onClick={onClearNarrowing}>
              清除筛选
            </Button>
          }
        />
      </TableMessageRow>
    );
  } else {
    body = view.groups.map((g) => (
      <Fragment key={g.key}>
        {g.label !== null && (
          <tr className="[--tint:var(--bg-hover)]" data-group="true">
            <th
              scope="rowgroup"
              colSpan={groupLead}
              className={cn(tableCell.body, tableCell.stickyLeft, 'z-[1] text-left font-normal')}
            >
              <GroupToggle
                collapsed={g.collapsed}
                onToggle={() => view.toggleCollapsed(g.key)}
                label={g.label}
                count={g.rows.length}
              />
            </th>
            {columns.length > groupLead && <td colSpan={columns.length - groupLead} className={tableCell.body} />}
            <td className={cn(tableCell.body, 'p-0')} />
          </tr>
        )}
        {!g.collapsed &&
          g.rows.map((row) => {
            const id = rowId(row);
            const active = activeId === id;
            const selected = selection?.isSelected(id) ?? false;
            return (
              <tr
                key={id}
                tabIndex={active || (!activeId && g === view.groups[0] && row === g.rows[0]) ? 0 : -1}
                data-row-id={id}
                data-active={active || undefined}
                data-selected={selected || undefined}
                data-focus-ring="none"
                aria-label={rowLabel(row)}
                onFocus={() => onActivate(id)}
                onClick={() => {
                  onActivate(id);
                  onOpen(row);
                }}
                className={rowClass(selected)}
              >
                <th scope="row" className={cn(tableCell.body, tableCell.stickyLeft, 'z-[1] text-left font-normal')}>
                  <ActiveBar />
                  <span className="flex min-w-0 items-center gap-2.5">
                    {selection ? (
                      <SelectAvatar
                        label={`选择 ${rowLabel(row)}`}
                        avatar={rowMark(row)}
                        selected={selected}
                        selectionMode={selection.active}
                        onToggle={(options) => selection.toggle(id, options)}
                      />
                    ) : (
                      <RowMark>{rowMark(row)}</RowMark>
                    )}
                    <span className="min-w-0 flex-1">{first.cell(row)}</span>
                  </span>
                </th>
                {rest.map((c) => (
                  <td key={c.id} className={cn(tableCell.body, edge(c.id))}>
                    {c.cell(row)}
                  </td>
                ))}
                {actions ? (
                  <RowActionsCell>
                    {/* Menus and dialogs opened from here portal out, but their React events still bubble to the row. */}
                    <span
                      className="contents"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onFocus={(e) => e.stopPropagation()}
                    >
                      {actions(row)}
                    </span>
                  </RowActionsCell>
                ) : (
                  <td className="w-0 p-0" />
                )}
              </tr>
            );
          })}
      </Fragment>
    ));
  }

  const hints = (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Keys variant="flat" keys={['J', 'K']} />
      移动
      <Kbd variant="flat" className="ml-1.5">
        ↵
      </Kbd>
      打开
      <span className="hidden items-center gap-1.5 @min-[1100px]:inline-flex">
        {selection && (
          <>
            <Kbd variant="flat" className="ml-1.5">
              X
            </Kbd>
            选择
          </>
        )}
        <Kbd variant="flat" className="ml-1.5">
          /
        </Kbd>
        搜索
      </span>
    </span>
  );

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={portRef}
        data-scrolled-x={scrolledX}
        className={cn(
          'data-grid group/grid absolute inset-0',
          fit ? 'overflow-x-hidden overflow-y-auto' : 'overflow-auto overscroll-x-contain',
        )}
      >
        <table
          className="data-grid-table border-separate border-spacing-0 text-13"
          style={tableStyle}
          aria-busy={state.kind === 'loading' || undefined}
        >
          <caption className="sr-only">{label}列表</caption>
          <colgroup>
            {columns.map((c) => (
              <col key={c.id} style={c.width ? { width: colWidth(c.width) } : undefined} />
            ))}
            <col style={{ width: 0 }} />
          </colgroup>
          <thead>
            <tr className="group/head [--tint:transparent]">
              {first && (
                <th
                  scope="col"
                  aria-sort={ariaSort(view.sort, first.sortValue ? first.id : undefined)}
                  className={cn(tableCell.head, tableCell.stickyLeft, 'z-[3]')}
                >
                  <span className="flex items-center gap-2.5">
                    {selection ? (
                      <SelectAllCheckbox
                        label={`选择全部${label}`}
                        disabled={shown === 0}
                        allSelected={selection.allSelected}
                        someSelected={selection.someSelected}
                        selectionMode={selection.active}
                        onToggle={selection.toggleAll}
                      />
                    ) : (
                      <RowMark />
                    )}
                    <SortHeader
                      label={first.label}
                      title={first.title}
                      sortKey={first.sortValue ? first.id : undefined}
                      sort={view.sort}
                      onSort={view.toggleSort}
                    />
                  </span>
                </th>
              )}
              {rest.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  aria-sort={ariaSort(view.sort, c.sortValue ? c.id : undefined)}
                  className={cn(tableCell.head, edge(c.id))}
                >
                  <SortHeader
                    label={c.label}
                    title={c.title}
                    sortKey={c.sortValue ? c.id : undefined}
                    sort={view.sort}
                    onSort={view.toggleSort}
                  />
                </th>
              ))}
              <th className="sticky top-0 right-0 z-[3] w-0 p-0" />
            </tr>
          </thead>
          <tbody>{body}</tbody>
          <tfoot>
            <tr className="[--tint:transparent]">
              <th
                scope="row"
                colSpan={groupLead}
                className={cn(tableCell.foot, tableCell.stickyLeft, 'z-[3] text-left font-normal')}
              >
                <span className="whitespace-nowrap tnum">{summary}</span>
              </th>
              {columns.length > groupLead && (
                <td colSpan={columns.length - groupLead} className={cn(tableCell.foot, 'pr-6 text-right')}>
                  <span className="hidden justify-end @min-[720px]:flex">{hints}</span>
                </td>
              )}
              <td className="sticky right-0 bottom-0 z-[2] w-0 p-0" />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
