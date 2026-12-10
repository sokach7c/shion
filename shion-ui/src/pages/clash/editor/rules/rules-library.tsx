import {
  ArrowRight01Icon as ArrowRight,
  CheckIcon as Check,
  Loading03Icon as Loader2,
  Search01Icon as Search,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { type RuleSearchItem, searchRulesApi } from '@/apis/clash';
import { type SelectGroup, SelectMenu } from '@/components/form/controls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  chipClass,
  displayName,
  displayRulePath,
  EditActions,
  editFrameClass,
  NoResolveToggle,
  ownerOf,
  PAGE_SIZE,
  RowActions,
  RuleEditorContext,
  rowClass,
  rulePath,
  smallSelectClass,
  targetName,
  typeBadgeClass,
  useDebounced,
  useTargetOptions,
} from '@/pages/clash/editor/rules/rule-fields';
import { sameTarget } from '@/pages/clash/editor/state/groups';
import { addRuleSets, type RuleSetDraft } from '@/pages/clash/editor/state/rule-actions';
import { enabledModules, moduleDisplayName, parseTargetKey, targetKey } from '@/pages/clash/editor/state/sources';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { queryKeys } from '@/services/query-keys';

export function RulesLibrary({ browse = false }: { browse?: boolean } = {}) {
  const meta = useClashMeta().data;
  const store = useContext(RuleEditorContext);
  const config = useStore(store, (s) => s.config);
  const update = useStore(store, (s) => s.update);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<RuleSearchItem[]>([]);
  const [addTo, setAddTo] = useState('');
  const needle = useDebounced(keyword.trim(), 300);
  const [kind, setKind] = useState<'geoip' | 'geosite'>('geosite');
  const ruleType = browse ? kind : 'all';
  const searching = browse || needle.length > 0;
  const enabled = new Set(enabledModules(config, meta));
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  const visibleModules = (meta?.modules ?? []).filter((m) => !hidden.has(m.id));
  const activeCustoms = (config.customProxyGroups ?? []).filter((g) => g.enabled !== false);

  const total = useQuery({
    queryKey: queryKeys.clash.rulesTotal,
    enabled: !browse,
    queryFn: ({ signal }) => searchRulesApi({ keyword: '', size: 1 }, signal),
    staleTime: 5 * 60_000,
  });
  const search = useInfiniteQuery({
    queryKey: queryKeys.clash.rulesSearch(needle, ruleType),
    enabled: searching,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      searchRulesApi({ keyword: needle, type: ruleType, page: pageParam, size: PAGE_SIZE }, signal),
    getNextPageParam: (last) => (last.page * last.size < last.totalMatched ? last.page + 1 : undefined),
    staleTime: 60_000,
  });
  const pages = searching ? (search.data?.pages ?? []) : [];
  const results = pages.flatMap((p) => p.items);
  const totalMatched = pages.at(-1)?.totalMatched;
  const totalRules = pages.at(-1)?.totalRules ?? total.data?.totalRules;
  const stale = pages.at(-1)?.source === 'stale';
  const loading = searching && search.isPending;

  useEffect(() => {
    if (!addTo) return;
    const ref = parseTargetKey(addTo);
    if (typeof ref === 'string') return;
    const ok =
      ref.kind === 'module' ? visibleModules.some((m) => m.id === ref.id) : activeCustoms.some((g) => g.id === ref.id);
    if (!ok) setAddTo('');
  }, [addTo, visibleModules, activeCustoms]);

  const groups: SelectGroup<string>[] = [
    {
      label: '内置组',
      options: visibleModules.map((m) => ({
        value: `module:${m.id}`,
        label: moduleDisplayName(m, config.proxyGroupNameOverrides),
      })),
    },
    {
      label: '自定义组',
      options: activeCustoms.length
        ? activeCustoms.map((g) => ({ value: `custom:${g.id}`, label: g.name }))
        : [{ value: '__none__', label: '暂无自定义组', disabled: true }],
    },
  ];

  const toggle = (rule: RuleSearchItem) =>
    setSelected((prev) =>
      prev.some((r) => r.id === rule.id) ? prev.filter((r) => r.id !== rule.id) : [...prev, rule],
    );

  const add = () => {
    const target = parseTargetKey(addTo);
    if (typeof target === 'string' || selected.length === 0) return;
    const name = targetName(target, meta, config);
    const conflicts = selected
      .map((rule) => ({ rule, owner: ownerOf(rule.id, meta, config) }))
      .filter((x) => x.owner && !sameTarget(x.owner, target))
      .map((x) => `- ${displayName(x.rule)}（${x.owner ? targetName(x.owner, meta, config) : ''}）`);
    if (conflicts.length) {
      toast.warning('规则集已在其他分流组中', {
        description: `以下规则集已在其他分流组中：\n${conflicts.slice(0, 8).join('\n')}${conflicts.length > 8 ? `\n... 以及 ${conflicts.length - 8} 条` : ''}`,
      });
      return;
    }
    const candidates = selected.filter((rule) => !ownerOf(rule.id, meta, config));
    const skippedExisting = selected.length - candidates.length;
    const drafts: RuleSetDraft[] = candidates.flatMap((rule) => {
      const path = rulePath(rule.url);
      return path
        ? [
            {
              id: rule.id,
              name: rule.nameZh || rule.name,
              path,
              behavior: rule.behavior,
              format: 'mrs' as const,
              noResolve: rule.behavior === 'ipcidr',
            },
          ]
        : [];
    });
    const skippedInvalid = candidates.length - drafts.length;
    if (drafts.length && target.kind === 'module' && !enabled.has(target.id)) {
      update(({ config: c }) => ({ config: { ...c, enabledGroups: [...enabledModules(c, meta), target.id] } }));
    }
    const added = drafts.length ? addRuleSets(target, drafts, store) : 0;
    const skipped = [
      skippedExisting + (drafts.length - added) > 0 ? `${skippedExisting + drafts.length - added} 条已存在` : '',
      skippedInvalid ? `${skippedInvalid} 条无法识别` : '',
    ].filter(Boolean);
    if (!added) {
      toast.warning('没有新增规则集', {
        description: skipped.length ? `所选规则集未添加：${skipped.join('，')}。` : '没有可添加的规则集。',
      });
      return;
    }
    toast.success('已添加规则集', {
      description: `已添加 ${added} 条规则集到「${name}」${skipped.length ? `，${skipped.join('，')}` : ''}。`,
    });
    setSelected([]);
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-5 items-center gap-2">
        <span className="text-12 font-medium text-fg">{browse ? 'MetaCubeX/meta-rules-dat' : '搜索规则集'}</span>
        <span className="ml-auto text-12 text-fg-3">
          {searching && typeof totalMatched === 'number'
            ? `匹配 ${totalMatched} · ${totalRules ? `${totalRules} 规则` : '规则库'}`
            : totalRules
              ? `${totalRules} 规则`
              : '规则库'}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {browse && (
          <SelectMenu
            value={kind}
            onChange={(v) => setKind(v === 'geoip' ? 'geoip' : 'geosite')}
            options={[
              { value: 'geosite', label: '域名规则（GeoSite）' },
              { value: 'geoip', label: 'IP 规则（GeoIP）' },
            ]}
            ariaLabel="仓库规则类别"
          />
        )}
        <div className="relative">
          <HugeiconsIcon
            aria-hidden="true"
            icon={Search}
            className="absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-fg-3"
          />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索: Netflix、Google、Steam、Telegram..."
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            aria-label="搜索规则集"
            className="pl-7"
          />
        </div>
        {loading && (
          <div className="flex items-center justify-center gap-1 py-1 text-12 text-fg-3">
            <HugeiconsIcon aria-hidden="true" icon={Loader2} className="h-3 w-3 animate-spin" />
            搜索中...
          </div>
        )}
        {search.isError && !loading && (
          <div className="py-1 text-center text-12 text-rose">
            {search.error.message} <Button onClick={() => void search.refetch()}>重试</Button>
          </div>
        )}

        {results.length > 0 && (
          <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-pill bg-inset/50 p-1.5 ring-1 ring-inset ring-line-subtle">
            {results.map((rule) => {
              const owner = ownerOf(rule.id, meta, config);
              const behavior = rule.behavior === 'ipcidr' ? 'IP' : '域名';
              if (owner) {
                const ownerEnabled = owner.kind === 'custom' || enabled.has(owner.id);
                return (
                  <div
                    key={rule.id}
                    className={cn(
                      'flex items-center gap-1.5 rounded-xs px-1.5 py-1.5 transition-colors',
                      ownerEnabled
                        ? 'bg-teal/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_30%,transparent)]'
                        : 'bg-amber/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)]',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-12 font-medium text-fg">{displayName(rule)}</span>
                        <Badge variant="outline" className="text-10 text-fg-3">
                          {behavior}
                        </Badge>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1">
                        <span className="text-10 text-fg-3">属于</span>
                        <span className="text-10 font-medium text-accent-text">{targetName(owner, meta, config)}</span>
                      </div>
                    </div>
                    {ownerEnabled ? (
                      <Badge className="bg-teal/20 text-10 text-teal shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_30%,transparent)]">
                        <HugeiconsIcon aria-hidden="true" icon={Check} className="mr-0.5 h-2.5 w-2.5" />
                        {owner.kind === 'custom' ? '已添加' : '已启用'}
                      </Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          update(({ config: c }) => ({
                            config: { ...c, enabledGroups: [...enabledModules(c, meta), owner.id] },
                          }))
                        }
                        className="rounded-pill text-10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_50%,transparent)] hover:bg-amber/20"
                      >
                        开启代理组
                      </Button>
                    )}
                  </div>
                );
              }
              const isSelected = selected.some((r) => r.id === rule.id);
              return (
                <button
                  type="button"
                  key={rule.id}
                  onClick={() => toggle(rule)}
                  aria-pressed={isSelected}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-xs px-1.5 py-1 text-left transition-colors',
                    isSelected ? 'bg-accent/20 text-accent-text' : 'text-fg hover:bg-hover',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-xs',
                      isSelected
                        ? 'bg-accent shadow-[inset_0_0_0_1px_var(--accent)]'
                        : 'shadow-[inset_0_0_0_1px_var(--line)]',
                    )}
                  >
                    {isSelected && (
                      <HugeiconsIcon aria-hidden="true" icon={Check} className="h-2.5 w-2.5 text-on-accent" />
                    )}
                  </span>
                  <span className="truncate text-12 font-medium">{displayName(rule)}</span>
                  <Badge variant="outline" className="shrink-0 text-10 text-fg-3">
                    {meta?.ruleCategories[rule.category]?.name ?? rule.category}
                  </Badge>
                  <Badge variant="outline" className="ml-auto shrink-0 text-10">
                    {behavior}
                  </Badge>
                </button>
              );
            })}
          </div>
        )}

        {searching && !loading && !search.isError && results.length === 0 && totalMatched === 0 && (
          <p className="py-2 text-center text-12 text-fg-3">未找到相关规则</p>
        )}

        {searching && results.length > 0 && (
          <div className="flex items-center justify-between">
            <span className="text-12 text-fg-3">
              {typeof totalMatched === 'number' ? `显示 ${results.length}/${totalMatched}` : `显示 ${results.length}`}
              {stale ? '（缓存）' : ''}
            </span>
            {search.hasNextPage && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void search.fetchNextPage()}
                disabled={search.isFetchingNextPage}
                className="rounded-pill text-fg shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover"
              >
                {search.isFetchingNextPage && (
                  <HugeiconsIcon aria-hidden="true" icon={Loader2} className="mr-1 h-3 w-3 animate-spin" />
                )}
                加载更多
              </Button>
            )}
          </div>
        )}

        {selected.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xs bg-accent/10 p-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_30%,transparent)]">
            <div className="flex items-center justify-between">
              <span className="text-12 text-fg">
                已选择 <span className="font-medium text-accent-text">{selected.length}</span> 条未分配的规则
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelected([])}
                className="p-0 text-fg-3 hover:bg-transparent hover:text-fg-3"
              >
                清空
              </Button>
            </div>
            <div className="flex flex-wrap gap-0.5">
              {selected.slice(0, 5).map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  onClick={() => toggle(rule)}
                  className="inline-flex items-center rounded-full bg-inset/40 px-1.5 py-0 text-12 text-fg hover:bg-hover"
                  aria-label={`取消选择 ${displayName(rule)}`}
                >
                  {displayName(rule)}
                  <HugeiconsIcon aria-hidden="true" icon={X} className="ml-0.5 h-2.5 w-2.5" />
                </button>
              ))}
              {selected.length > 5 && <Badge variant="outline">+{selected.length - 5}</Badge>}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-12 text-fg-3">添加到:</span>
              <SelectMenu
                value={addTo}
                onChange={setAddTo}
                groups={groups}
                placeholder="选择代理组..."
                ariaLabel="添加到代理组"
                itemClassName="text-12"
                className={cn(smallSelectClass, 'flex-1 text-12')}
              />
              <Button variant="strong" size="sm" onClick={add} disabled={!addTo} className="shrink-0">
                添加
              </Button>
            </div>
          </div>
        )}

        <AddedRuleSets showHint={!keyword && selected.length === 0} totalRules={totalRules} />
      </div>
    </div>
  );
}

/** 自定义规则集（来自规则库或手动链接）列表，可改目标与 no-resolve */
export function AddedRuleSets({ showHint, totalRules }: { showHint: boolean; totalRules?: number }) {
  const meta = useClashMeta().data;
  const store = useContext(RuleEditorContext);
  const config = useStore(store, (s) => s.config);
  const update = useStore(store, (s) => s.update);
  const options = useTargetOptions().filter((o) => o.kind !== 'literal');
  const [editing, setEditing] = useState<{ id: string; target: string; noResolve: boolean } | null>(null);
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  const sets = (config.customRuleSets ?? []).filter(
    (s) => !(typeof s.target !== 'string' && s.target.kind === 'module' && hidden.has(s.target.id)),
  );
  const remove = (id: string) => {
    update(({ config: c }) => ({
      config: {
        ...c,
        customRuleSets: (c.customRuleSets ?? []).filter((s) => s.id !== id),
        ruleOrder: (c.ruleOrder ?? []).filter((k) => k !== `ruleset:${id}`),
      },
    }));
    if (editing?.id === id) setEditing(null);
  };
  const save = () => {
    if (!editing) return;
    const target = parseTargetKey(editing.target);
    if (typeof target === 'string') return;
    const current = config.customRuleSets?.find((s) => s.id === editing.id);
    if (!current) return setEditing(null);
    if (
      (config.customRuleSets ?? []).some(
        (s) => s.id !== current.id && s.path === current.path && sameTarget(s.target, target),
      )
    ) {
      toast.warning('规则集已存在', { description: '目标分流组里已经有同名规则集，请先移除重复项。' });
      return;
    }
    if (target.kind === 'module' && !enabledModules(config, meta).includes(target.id)) {
      update(({ config: c }) => ({ config: { ...c, enabledGroups: [...enabledModules(c, meta), target.id] } }));
    }
    update(({ config: c }) => ({
      config: {
        ...c,
        customRuleSets: (c.customRuleSets ?? []).map((s) =>
          s.id === current.id ? { ...s, target, noResolve: editing.noResolve || undefined } : s,
        ),
      },
    }));
    setEditing(null);
  };

  if (sets.length === 0) {
    if (!showHint) return null;
    return (
      <p className="py-2 text-center text-12 leading-5 text-fg-3">
        {typeof totalRules === 'number' ? (
          <>
            从<span className="font-semibold text-teal tabular-nums">{totalRules}</span>
            条在线规则集中搜索并添加你需要的规则
          </>
        ) : (
          '从在线规则集中搜索并添加你需要的规则'
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1 border-t border-line-subtle pt-3">
      <div className="flex min-h-5 items-center gap-2">
        <span className="text-12 font-medium text-fg-3">已添加规则集</span>
        <span className="ml-auto text-12 text-fg-3 tnum">{sets.length} 个</span>
      </div>
      <div className="flex flex-col gap-1">
        {sets.map((set) => {
          const path = displayRulePath(set.path);
          if (editing?.id === set.id) {
            return (
              <div key={set.id} className={editFrameClass}>
                <div className="flex flex-wrap items-center gap-1">
                  <div
                    className="flex h-7 min-w-[min(9rem,100%)] flex-[999_1_11rem] items-center truncate rounded-pill bg-inset/50 px-2 font-mono text-12 text-fg ring-1 ring-inset ring-line-subtle"
                    title={path}
                  >
                    {path}
                  </div>
                  <div className="flex flex-[1_1_auto] flex-wrap items-center justify-end gap-1">
                    <SelectMenu
                      value={editing.target}
                      onChange={(target) => setEditing({ ...editing, target })}
                      options={options}
                      ariaLabel="规则集目标"
                      itemClassName="text-12"
                      className={cn(smallSelectClass, 'w-40 min-w-0')}
                    />
                    <NoResolveToggle
                      label={`设置 ${set.name} no-resolve`}
                      checked={editing.noResolve}
                      onCheckedChange={(noResolve) => setEditing({ ...editing, noResolve })}
                    />
                    <EditActions
                      kind="规则集"
                      onSave={save}
                      onCancel={() => setEditing(null)}
                      onDelete={() => remove(set.id)}
                      saveDisabled={!editing.target}
                    />
                  </div>
                </div>
              </div>
            );
          }
          const name = targetName(set.target, meta, config) || '目标分流组不可用';
          return (
            <div key={set.id} className={rowClass}>
              <span className={typeBadgeClass}>RULE-SET</span>
              <span className="max-w-[16rem] min-w-0 truncate font-mono text-fg" title={path}>
                {path}
              </span>
              {set.noResolve && <span className={cn(chipClass, 'text-fg-3')}>no-resolve</span>}
              <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="h-3 w-3 shrink-0 text-fg-3" />
              <span className={cn(chipClass, 'max-w-[11rem] truncate text-fg')} title={name}>
                {name}
              </span>
              <RowActions
                kind="规则集"
                onEdit={() =>
                  setEditing({ id: set.id, target: targetKey(set.target), noResolve: Boolean(set.noResolve) })
                }
                onDelete={() => remove(set.id)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
