import { Add01Icon, PencilIcon, TrashIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { useStore } from 'zustand';
import type { CustomProxyGroup, GroupType, LoadBalanceStrategy, ProxyModule } from '@/apis/clash';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { ComposeSection } from '@/components/form/compose';
import { Button, IconButton } from '@/components/ui/button';
import { GroupTypeMenu, NameEditor } from '@/pages/clash/editor/groups/group-common';
import { removeCustomGroup, renamePolicyReferences } from '@/pages/clash/editor/state/draft-actions';
import { buildName, groupTypeLabel, parseNameDraft } from '@/pages/clash/editor/state/groups';
import { moduleDisplayName, newId } from '@/pages/clash/editor/state/sources';
import type { createEditorStore } from '@/pages/clash/editor/state/store';

type DraftStore = ReturnType<typeof createEditorStore>;

function GroupForm({
  group,
  store,
  modules,
  close,
}: {
  group?: CustomProxyGroup;
  store: DraftStore;
  modules: ProxyModule[];
  close: () => void;
}) {
  const [name, setName] = useState(() => (group ? parseNameDraft(group.name, group.emoji) : { emoji: '🎯', name: '' }));
  const [strategy, setStrategy] = useState<{ groupType: GroupType; strategy?: LoadBalanceStrategy }>({
    groupType: group?.advanced?.groupType ?? group?.groupType ?? 'select',
    strategy: group?.advanced?.strategy ?? group?.strategy,
  });
  const [error, setError] = useState('');
  function apply() {
    const full = buildName(name);
    if (!full) return setError('请输入分组名称。');
    const { config, update } = store.getState();
    const taken = new Set([
      'DIRECT',
      'REJECT',
      ...modules.map((m) => moduleDisplayName(m, config.proxyGroupNameOverrides)),
      ...(config.customProxyGroups ?? []).filter((g) => g.id !== group?.id).map((g) => g.name),
      ...(config.dialerProxyGroups ?? []).map((g) => g.name),
    ]);
    if (taken.has(full)) return setError('这个分组名称已被使用。');
    update((current) => {
      const renamed =
        group && full !== group.name ? renamePolicyReferences(current, group.name, full).config : current.config;
      const groups = renamed.customProxyGroups ?? [];
      const fields = { name: full, emoji: name.emoji, groupType: strategy.groupType, strategy: strategy.strategy };
      const next = group
        ? groups.map((g) =>
            g.id === group.id
              ? {
                  ...g,
                  ...fields,
                  advanced: g.advanced && { ...g.advanced, groupType: undefined, strategy: undefined },
                }
              : g,
          )
        : [...groups, { ...fields, id: newId('grp_'), enabled: true, includeInGroupMembers: true }];
      return {
        config: {
          ...renamed,
          customProxyGroups: next,
          ...(group &&
            full !== group.name && {
              customRuleSets: renamed.customRuleSets?.map((rule) =>
                rule.target === group.name ? { ...rule, target: full } : rule,
              ),
            }),
        },
      };
    });
    close();
  }
  return (
    <div className="grid gap-3 rounded-card bg-inset p-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <NameEditor
          value={name}
          onChange={(v) => {
            setName(v);
            setError('');
          }}
          autoFocus
          placeholder="分组名称"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              apply();
            }
          }}
        />
        <GroupTypeMenu value={strategy.groupType} strategy={strategy.strategy} onChange={setStrategy} />
      </div>
      {error && (
        <p role="alert" className="text-12 text-rose">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          取消
        </Button>
        <Button variant="strong" onClick={apply} disabled={!name.name.trim()}>
          {group ? '应用修改' : '添加分组'}
        </Button>
      </div>
    </div>
  );
}

export function TemplateGroups({ store, modules }: { store: DraftStore; modules: ProxyModule[] }) {
  const groups = useStore(store, (s) => s.config.customProxyGroups) ?? [];
  const [editor, setEditor] = useState<string | null>(null);
  return (
    <ComposeSection
      label="自定义分组"
      aside={
        <Button disabled={editor !== null} onClick={() => setEditor('')}>
          <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
          新建分组
        </Button>
      }
    >
      {editor === '' && <GroupForm store={store} modules={modules} close={() => setEditor(null)} />}
      {!groups.length && editor === null && (
        <p className="text-12 text-fg-3">暂无自定义分组。添加后可在分流规则中选择它作为目标。</p>
      )}
      {groups.map((group) =>
        editor === group.id ? (
          <GroupForm key={group.id} group={group} store={store} modules={modules} close={() => setEditor(null)} />
        ) : (
          <div key={group.id} className="flex min-w-0 items-center gap-3 rounded-control bg-inset px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-13 font-medium break-words text-fg">{group.name}</p>
              <p className="text-12 text-fg-3">
                {group.enabled === false && '已停用 · '}
                {groupTypeLabel(
                  group.advanced?.groupType ?? group.groupType,
                  group.advanced?.strategy ?? group.strategy,
                )}
              </p>
            </div>
            <IconButton label={`编辑分组 ${group.name}`} disabled={editor !== null} onClick={() => setEditor(group.id)}>
              <HugeiconsIcon icon={PencilIcon} />
            </IconButton>
            <ConfirmPopover
              title={`删除「${group.name}」？`}
              description="指向这个分组的自定义规则和规则集也会移除。保存模板后生效。"
              variant="destructive"
              confirmText="删除分组"
              onConfirm={() => store.getState().update((draft) => removeCustomGroup(draft, group.id))}
              trigger={
                <IconButton label={`删除分组 ${group.name}`} disabled={editor !== null}>
                  <HugeiconsIcon icon={TrashIcon} />
                </IconButton>
              }
            />
          </div>
        ),
      )}
    </ComposeSection>
  );
}
