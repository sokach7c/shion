import {
  ArrowDownWideNarrowIcon as ArrowDownWideNarrow,
  ArrowRight01Icon as ArrowRight,
  CopyIcon as Copy,
  FileCodeIcon as FileCode,
  FileAddIcon as FilePlus2,
  PencilIcon as Pencil,
  Search01Icon as Search,
  Timer01Icon as Timer,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { deleteTemplateApi, getTemplateApi, listTemplatesApi, type TemplateSummary } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { ComposeHeader } from '@/components/form/compose';
import { FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { TableSearch, toolbarChipClass } from '@/components/table/table-toolbar';
import { ViewTabs } from '@/components/table/view-tabs';
import { Button, ButtonLink } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { Menu, type MenuEntry } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast';
import { useRetained } from '@/hooks/use-dialog-content';
import { PageContainer } from '@/layout/components/page-container';
import { TemplateUploadDialog } from '@/pages/clash/editor/editor-dialogs';
import { moduleDisplayName, templatesKey } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import {
  formatTemplateDate,
  NewTemplateCard,
  TemplateCard,
  TemplateFigures,
  TemplateGlyph,
  templateTint,
} from '@/pages/clash/templates/template-card';
import { TemplateCreateDialog } from '@/pages/clash/templates/template-create-dialog';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { errorMessage } from '@/utils/errors';

type Tab = 'builtin' | 'mine';
type SortKey = 'recent' | 'name' | 'size';

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const editorUrl = (id: string) => `/clash/editor?template=${encodeURIComponent(id)}`;

const sortOptions: { value: SortKey; label: string }[] = [
  { value: 'recent', label: '最近更新' },
  { value: 'name', label: '名称' },
  { value: 'size', label: '规则规模' },
];

function sortTemplates(items: TemplateSummary[], sort: SortKey) {
  const time = (t: TemplateSummary) => Date.parse(t.updatedAt ?? t.createdAt ?? '') || 0;
  const size = (t: TemplateSummary) => (t.proxyGroupCount ?? 0) + (t.ruleCount ?? 0);
  return [...items].sort((a, b) =>
    sort === 'name'
      ? collator.compare(a.name, b.name)
      : sort === 'size'
        ? size(b) - size(a)
        : time(b) - time(a) || collator.compare(a.name, b.name),
  );
}

function DetailBody({ template }: { template: TemplateSummary }) {
  const meta = useClashMeta().data;
  const detail = useQuery({
    queryKey: queryKeys.clash.template(template.id),
    queryFn: ({ signal }) => getTemplateApi(template.id, signal),
  });
  if (detail.isPending) return <LoadingBlock label="正在加载模板详情…" className="min-h-40" />;
  if (detail.isError)
    return (
      <div className="flex items-center gap-2 text-12 text-rose" role="alert">
        {detail.error.message}
        <Button variant="outline" size="xs" onClick={() => void detail.refetch()}>
          重试
        </Button>
      </div>
    );
  const config = detail.data.config;
  const modules = new Map((meta?.modules ?? []).map((m) => [m.id, m]));
  const groups = config.enabledProxyGroups.map((id) => {
    const m = modules.get(id);
    return m ? moduleDisplayName(m, config.proxyGroupNameOverrides as Record<string, string> | undefined) : id;
  });
  const sections = [
    { title: '分流组', items: groups },
    { title: '自定义分组', items: config.customProxyGroups.map((g) => g.name) },
    { title: '规则集', items: config.customRuleSets.map((r) => r.name) },
    { title: '自定义规则', items: config.customRules.map((r) => `${r.type},${r.value}`), mono: true },
    { title: '链式代理', items: config.dialerProxyGroups.map((g) => g.name) },
  ].filter((s) => s.items.length);
  return (
    <div className="flex flex-col gap-4">
      <p className="flex flex-wrap items-center gap-1.5 text-12 text-fg-3">
        <Tag icon={Timer} mono title={config.testUrl}>
          每 {config.testInterval} 秒测速
        </Tag>
        <span className="min-w-0 truncate font-mono" title={config.testUrl}>
          {config.testUrl}
        </span>
      </p>
      {sections.map((section, sectionIndex) => (
        <section
          key={section.title}
          className="flex rise-in flex-col gap-2"
          style={{ animationDelay: `${sectionIndex * 50}ms` }}
        >
          <h3 className="flex items-center gap-2 text-13 font-medium text-fg-2">
            {section.title}
            <span className="text-12 font-normal text-fg-3 tabular-nums">{section.items.length}</span>
          </h3>
          <ul className="flex flex-wrap gap-1">
            {section.items.slice(0, 60).map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 列表可能含重复值
              <li key={`${index}-${item}`} className="max-w-full">
                <Tag mono={section.mono} title={item}>
                  {item}
                </Tag>
              </li>
            ))}
            {section.items.length > 60 && (
              <li className="px-1 text-12 leading-5 text-fg-3">等 {section.items.length} 项</li>
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}

function DetailDialog({
  template: current,
  onOpenChange,
  onEdit,
  onDuplicate,
}: {
  template: TemplateSummary | null;
  onOpenChange: (open: boolean) => void;
  onEdit: (template: TemplateSummary) => void;
  onDuplicate: (template: TemplateSummary) => void;
}) {
  // 关闭退场时保留上一个模板的内容，避免弹窗闪成空框
  const template = useRetained(current);
  return (
    <DialogRoot open={current !== null} onOpenChange={onOpenChange}>
      <FormDialogContent className="sm:max-w-160">
        {template && (
          <>
            <FormDialogBody>
              <ComposeHeader title={template.name} description={template.description || '没有填写说明。'} />
              <div className="flex items-center gap-3 rounded-card bg-inset/60 pl-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                <TemplateGlyph tint={templateTint(template)} />
                <TemplateFigures template={template} className="min-w-0 flex-1" />
              </div>
              <DetailBody template={template} />
            </FormDialogBody>
            <FormDialogFooter
              message={
                template.builtin
                  ? '内置模板随系统更新。'
                  : `更新于 ${formatTemplateDate(template.updatedAt ?? template.createdAt)}`
              }
            >
              {!template.builtin && (
                <Button variant="ghost" size="sm" onClick={() => onEdit(template)}>
                  <HugeiconsIcon aria-hidden="true" icon={Pencil} />
                  编辑
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => onDuplicate(template)}>
                <HugeiconsIcon aria-hidden="true" icon={Copy} />
                以此为起点创建
              </Button>
              <ButtonLink variant="primary" to={editorUrl(template.id)} size="sm">
                用此模板新建
                <HugeiconsIcon aria-hidden="true" icon={ArrowRight} />
              </ButtonLink>
            </FormDialogFooter>
          </>
        )}
      </FormDialogContent>
    </DialogRoot>
  );
}

export default function ClashTemplatesPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('builtin');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('recent');
  const [opened, setOpened] = useState<TemplateSummary | null>(null);
  const [editing, setEditing] = useState<TemplateSummary | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [create, setCreate] = useState<{ base?: string } | null>(null);

  const builtin = useQuery({
    queryKey: templatesKey('builtin'),
    queryFn: ({ signal }) => listTemplatesApi('builtin', signal),
  });
  const mine = useQuery({ queryKey: templatesKey('mine'), queryFn: ({ signal }) => listTemplatesApi('mine', signal) });
  const list = tab === 'builtin' ? builtin : mine;

  const remove = async (template: TemplateSummary) => {
    const ok = await confirmDialog({
      title: `删除模板「${template.name}」？`,
      description: '已用此模板生成的订阅不受影响。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await deleteTemplateApi(template.id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.clash.templatesAll });
      toast.success(`已删除 ${template.name}`);
    } catch (error) {
      toast.error(errorMessage(error, '删除失败'));
    }
  };

  /** 上传的是配置生成器中当前的分组与规则；没有草稿时先去生成器 */
  const upload = async () => {
    if (Object.keys(useEditorStore.getState().config).length > 0) return setUploadOpen(true);
    const ok = await confirmDialog({
      title: '还没有可上传的配置',
      description: '模板来自配置生成器中的分组、规则与基础设置。先到配置生成器调整好后再上传。',
      confirmText: '前往配置生成器',
      cancelText: '取消',
    });
    if (ok) navigate('/clash/editor');
  };

  const needle = query.trim().toLowerCase();
  const items = sortTemplates(
    (list.data ?? []).filter((t) => !needle || `${t.name} ${t.description}`.toLowerCase().includes(needle)),
    sort,
  );
  const tabs = [
    { id: 'builtin' as const, label: '默认模板', count: builtin.data?.length },
    { id: 'mine' as const, label: '我的模板', count: mine.data?.length },
  ];

  const sortEntries: MenuEntry[] = [
    { type: 'label', label: '排序方式' },
    ...sortOptions.map<MenuEntry>((option) => ({
      id: option.value,
      label: option.label,
      checked: sort === option.value,
      onSelect: () => setSort(option.value),
    })),
  ];
  const loadError = [builtin.isError && '默认模板', mine.isError && '我的模板'].filter(Boolean).join('、');

  return (
    <>
      <PageContainer
        crumbs={[{ label: '在线工具' }, { label: '模板管理' }]}
        title="模板管理"
        description="管理 Clash 配置使用的代理分组、分流规则和测速设置。"
        extra={loadError && <span className="text-amber">{loadError}加载失败</span>}
        actions={() => (
          <>
            <Button variant="outline" onClick={() => void upload()} title="把配置生成器中的当前草稿保存为模板">
              <HugeiconsIcon aria-hidden="true" icon={Upload} strokeWidth={1.75} />
              <span className="max-md:sr-only">上传当前配置</span>
            </Button>
            <Button variant="primary" disabled={!builtin.data && !mine.data?.length} onClick={() => setCreate({})}>
              <HugeiconsIcon aria-hidden="true" icon={FilePlus2} strokeWidth={1.75} />
              <span className="max-sm:sr-only">新建模板</span>
            </Button>
          </>
        )}
        tabs={<ViewTabs label="模板来源" value={tab} onChange={setTab} views={tabs} />}
        bodyClassName="pb-10"
      >
        <div className="flex h-12 items-center gap-2 px-6 max-md:px-3">
          <TableSearch
            value={query}
            onChange={setQuery}
            label="搜索模板"
            placeholder="搜索名称或说明…"
            clearLabel="清除搜索"
          />
          <span className="min-w-0 flex-1 truncate text-12 text-fg-3 tnum" aria-live="polite">
            {list.data && (needle ? `${items.length} / ${list.data.length} 个模板` : `${list.data.length} 个模板`)}
          </span>
          <Menu
            entries={sortEntries}
            align="end"
            width={160}
            trigger={
              <button type="button" className={toolbarChipClass}>
                <HugeiconsIcon
                  aria-hidden="true"
                  icon={ArrowDownWideNarrow}
                  className="size-3.5 text-fg-3"
                  strokeWidth={1.75}
                />
                <span className="text-fg-3 max-md:hidden">排序</span>
                <span className="font-medium text-fg">
                  {sortOptions.find((option) => option.value === sort)?.label}
                </span>
              </button>
            }
          />
        </div>

        <div className="px-6 pb-6 max-md:px-3">
          {list.isPending ? (
            <LoadingBlock label="正在加载模板…" className="min-h-64" />
          ) : list.isError ? (
            <EmptyState
              tone="danger"
              icon={FileCode}
              title="模板加载失败"
              description={list.error.message}
              action={
                <Button variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>
                  重试
                </Button>
              }
            />
          ) : items.length === 0 && (needle || tab === 'builtin') ? (
            needle ? (
              <EmptyState
                icon={Search}
                title="没有匹配的模板"
                description={`没有名称或说明包含「${query.trim()}」的模板。`}
                action={
                  <Button variant="outline" onClick={() => setQuery('')}>
                    清除搜索
                  </Button>
                }
              />
            ) : (
              <EmptyState icon={Upload} title="暂无默认模板" description="默认模板随系统内置提供。" />
            )
          ) : (
            // Remount on tab / sort change so the cards animate in again.
            <div key={`${tab}-${sort}`} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {tab === 'mine' && !needle && (
                <NewTemplateCard onCreate={() => setCreate({})} onUpload={() => void upload()} />
              )}
              {items.map((template, index) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  index={index}
                  onOpen={() => setOpened(template)}
                  onApply={() => navigate(editorUrl(template.id))}
                  onEdit={template.builtin ? undefined : () => setEditing(template)}
                  onDelete={template.builtin ? undefined : () => void remove(template)}
                />
              ))}
            </div>
          )}
        </div>
      </PageContainer>

      <DetailDialog
        template={opened}
        onOpenChange={(open) => !open && setOpened(null)}
        onEdit={(template) => {
          setOpened(null);
          setEditing(template);
        }}
        onDuplicate={(template) => {
          setOpened(null);
          setCreate({ base: template.id });
        }}
      />
      <TemplateCreateDialog
        open={create !== null || editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
            setCreate(null);
          }
        }}
        builtin={builtin.data ?? []}
        mine={mine.data ?? []}
        initialBase={editing?.id ?? create?.base}
        editing={Boolean(editing)}
        onCreated={() => setTab('mine')}
      />
      <TemplateUploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
    </>
  );
}
