import {
  Tick02Icon as Check,
  GaugeIcon as Gauge,
  Layers01Icon as Layers,
  Link02Icon as Link2,
  RotateCcwIcon as RotateCcw,
  Route01Icon as Route,
  Settings02Icon as Settings,
  SourceCodeIcon as SourceCode,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useStore } from 'zustand';
import {
  createTemplateApi,
  getTemplateApi,
  type ProxyModule,
  type TemplateConfig,
  type TemplateDetail,
  type TemplateSummary,
  updateTemplateApi,
  validateTemplateApi,
} from '@/apis/clash';
import { CodeEditor } from '@/components/code-editor';
import { LoadingBlock, LoadingText } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeNote,
  ComposeSection,
  ComposeTitle,
  IconInput,
  InlineInput,
  optionChip,
  optionIdle,
  optionOn,
  Sentence,
  SubmitKbd,
} from '@/components/form/compose';
import { ChipToggle, FormDialogFooter, RadioDot } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { useOpenSession, useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { ManualRules } from '@/pages/clash/editor/rules/manual-rules';
import { RuleEditorContext } from '@/pages/clash/editor/rules/rule-fields';
import { RulesLibrary } from '@/pages/clash/editor/rules/rules-library';
import { moduleCategoryLabels } from '@/pages/clash/editor/state/sources';
import { createEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { TemplateGroups } from '@/pages/clash/templates/template-groups';
import { queryKeys } from '@/services/query-keys';

const visualSections = ['基本信息', '代理分组', '分流规则'] as const;
type Section = (typeof visualSections)[number];
type Step = Section | '源文件';

const steps: { id: Step; icon: IconSvgElement; hint: string }[] = [
  { id: '基本信息', icon: Settings, hint: '名称、起点与测速' },
  { id: '代理分组', icon: Layers, hint: '内置与自定义分组' },
  { id: '分流规则', icon: Route, hint: '规则集与自定义规则' },
  { id: '源文件', icon: SourceCode, hint: '直接编辑 JSON' },
];

const URL_PATTERN = /^https?:\/\/[^\s/]+/i;

/**
 * 「空模板」起点：只在前端存在，不对应已保存的模板。服务端要求至少一个可见代理组，
 * 因此保留「节点选择」与兜底的「漏网之鱼」两个组（均不带分流规则），其余设置取内置精简版的默认值。
 */
export const BLANK_TEMPLATE_ID = 'blank';
const BLANK_GROUPS = ['select', 'final'];
const BLANK_SUMMARY: TemplateSummary = {
  id: BLANK_TEMPLATE_ID,
  version: 1,
  name: '空模板',
  description: '只含节点选择与漏网之鱼，没有分流规则，从零搭建。',
  builtin: true,
  proxyGroupCount: BLANK_GROUPS.length,
  ruleCount: 0,
  createdAt: null,
  updatedAt: null,
};

async function loadBase(id: string, signal: AbortSignal): Promise<TemplateDetail> {
  if (id !== BLANK_TEMPLATE_ID) return getTemplateApi(id, signal);
  const seed = await getTemplateApi('builtin-minimal', signal);
  return {
    ...BLANK_SUMMARY,
    config: {
      ...seed.config,
      template: 'minimal',
      enabledProxyGroups: BLANK_GROUPS,
      hiddenProxyGroups: [],
      customProxyGroups: [],
      customRuleSets: [],
      customRules: [],
      dialerProxyGroups: [],
      proxyGroupAdvanced: {},
      builtinRuleEdits: {},
      ruleOrder: [],
      proxyGroupNameOverrides: {},
    },
  };
}
const INTERVAL_PRESETS = ['60', '300', '600'];

function groupByCategory(modules: ProxyModule[]) {
  const groups = new Map<string, ProxyModule[]>();
  for (const m of modules) groups.set(m.category, [...(groups.get(m.category) ?? []), m]);
  return [...groups.entries()];
}

type FormProps = {
  builtin: TemplateSummary[];
  mine: TemplateSummary[];
  initialBase: string;
  editing?: boolean;
  onCreated: (template: TemplateSummary) => void;
  onClose: () => void;
};

/** 起点模板卡片：名称、说明与分组 / 规则数，单选。 */
function BasePicker({
  builtin,
  mine,
  value,
  loading,
  onChange,
}: {
  builtin: TemplateSummary[];
  mine: TemplateSummary[];
  value: string;
  loading: boolean;
  onChange: (id: string) => void;
}) {
  const lists = [
    { label: '从零开始', items: [BLANK_SUMMARY] },
    { label: '默认模板', items: builtin },
    { label: '我的模板', items: mine },
  ].filter((list) => list.items.length);
  return (
    <ComposeSection
      label="起点模板"
      help="新模板复制起点的分组、规则与测速设置。更换起点会重新载入这些内容，已做的调整不会保留。"
      aside={loading && <LoadingText className="text-12">正在载入…</LoadingText>}
    >
      <div role="radiogroup" aria-label="起点模板" className="flex flex-col gap-3">
        {lists.map((list) => (
          <div key={list.label} className="flex flex-col gap-1.5">
            <p className="text-11 font-medium text-fg-3">{list.label}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {list.items.map((item) => {
                const on = item.id === value;
                const counts = [
                  item.proxyGroupCount !== null && `${item.proxyGroupCount} 个分组`,
                  item.ruleCount !== null && `${item.ruleCount} 条规则`,
                ].filter(Boolean);
                return (
                  // biome-ignore lint/a11y/useSemanticElements: 卡片式单选按钮，沿用 button + role=radio 的 ARIA 模式
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => onChange(item.id)}
                    className={cn(
                      optionChip,
                      'items-start gap-2.5 px-3 py-2.5 transition-shadow',
                      on ? optionOn : optionIdle,
                    )}
                  >
                    <RadioDot on={on} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-13 font-medium text-fg">{item.name}</span>
                      <span className="line-clamp-1 text-12 text-fg-3">{item.description || '没有填写说明。'}</span>
                      {counts.length > 0 && <span className="text-11 text-fg-3 tnum">{counts.join(' · ')}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </ComposeSection>
  );
}

function CreateForm(props: FormProps) {
  const [baseId, setBaseId] = useState(props.initialBase);
  const base = useQuery({
    queryKey: queryKeys.clash.template(baseId),
    queryFn: ({ signal }) => loadBase(baseId, signal),
    // 切换起点时保留当前表单，载入完成后再替换，避免整块闪成加载态。
    placeholderData: keepPreviousData,
  });
  const [name, setName] = useState(props.editing ? (props.mine.find((t) => t.id === baseId)?.name ?? '') : '');
  const [description, setDescription] = useState(
    props.editing ? (props.mine.find((t) => t.id === baseId)?.description ?? '') : '',
  );
  const basePicker = !props.editing && (
    <BasePicker
      builtin={props.builtin}
      mine={props.mine}
      value={baseId}
      loading={base.isPlaceholderData}
      onChange={setBaseId}
    />
  );
  if (!base.data)
    return (
      <>
        <div className="shrink-0 border-b border-line-subtle px-5 pb-4">
          <ComposeHeader title={props.editing ? '编辑模板' : '新建模板'} />
        </div>
        <FormDialogBody className="pt-4">
          {base.isError ? (
            <Notice
              tone="error"
              title="模板加载失败"
              action={
                <Button size="xs" variant="outline" onClick={() => void base.refetch()}>
                  重试
                </Button>
              }
            >
              {base.error.message}
            </Notice>
          ) : (
            <LoadingBlock label="正在加载模板…" className="min-h-60" />
          )}
          {basePicker}
        </FormDialogBody>
      </>
    );
  return (
    <TemplateForm
      key={base.data.id}
      {...props}
      base={base.data}
      basePicker={basePicker}
      name={name}
      setName={setName}
      description={description}
      setDescription={setDescription}
    />
  );
}

/** 内置分组的一行：勾选状态、图标名称与说明。 */
function ModuleToggle({ module, on, onChange }: { module: ProxyModule; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      title={module.description || undefined}
      className={cn(
        'flex min-w-0 pressable items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
        on ? 'bg-selected' : 'hover:bg-hover',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex size-4 shrink-0 items-center justify-center rounded-xs transition-colors',
          on ? 'bg-accent text-on-accent' : 'shadow-[inset_0_0_0_1px_var(--line-strong)]',
        )}
      >
        {on && <HugeiconsIcon icon={Check} className="size-3" strokeWidth={2.5} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate text-13', on ? 'font-medium text-fg' : 'text-fg-2')}>
          {/* 内置分组名称本身带有 emoji，单独展示 emoji 时需从名称中去掉，避免出现两个图标 */}
          {module.emoji && <span className="mr-1">{module.emoji}</span>}
          {module.emoji && module.name.startsWith(module.emoji)
            ? module.name.slice(module.emoji.length).trimStart()
            : module.name}
        </span>
        {module.description && <span className="truncate text-11 text-fg-3">{module.description}</span>}
      </span>
    </button>
  );
}

function TemplateForm({
  base,
  basePicker,
  editing,
  name,
  setName,
  description,
  setDescription,
  onCreated,
  onClose,
}: FormProps & {
  base: TemplateDetail;
  basePicker: React.ReactNode;
  name: string;
  setName: (value: string) => void;
  description: string;
  setDescription: (value: string) => void;
}) {
  const queryClient = useQueryClient();
  const meta = useClashMeta();
  const [store] = useState(() => createEditorStore({ ...base.config, enabledGroups: base.config.enabledProxyGroups }));
  const draft = useStore(store, (s) => s.config);
  const patch = useStore(store, (s) => s.patchConfig);
  const [template, setTemplate] = useState(base.config);
  const [expectedVersion] = useState(base.version);
  const [section, setSection] = useState<Section>(editing ? '代理分组' : '基本信息');
  const [visitedRules, setVisitedRules] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState(base.config.testUrl);
  const [interval, setTestInterval] = useState(String(base.config.testInterval));
  const [touched, setTouched] = useState(false);
  const modules = meta.data?.modules ?? [];
  const picked = draft.enabledGroups ?? [];
  const selected = new Set(picked);
  const hidden = new Set(draft.hiddenProxyGroups);
  const visibleCount = picked.filter((id) => !hidden.has(id)).length;
  const missingCore = modules.filter((m) => m.category === 'core' && !selected.has(m.id));
  const baseGroups = new Set(base.config.enabledProxyGroups);
  const changedFromBase = picked.length !== baseGroups.size || picked.some((id) => !baseGroups.has(id));
  const customGroups = draft.customProxyGroups?.length ?? 0;
  const ruleSets = draft.customRuleSets?.length ?? 0;
  const rules = draft.customRules?.length ?? 0;
  function setSelected(next: Set<string>) {
    patch({ enabledGroups: [...next] });
  }
  const intervalValue = Number(interval);
  const errors = {
    name: !name.trim() ? '请输入模板名称。' : null,
    groups: visibleCount === 0 ? '至少保留一个可见的代理组。' : null,
    url: !URL_PATTERN.test(testUrl.trim()) ? '测速地址需为 HTTP(S) 链接。' : null,
    interval:
      !/^\d+$/.test(interval) || intervalValue < 1 || intervalValue > 86400 ? '测速间隔请输入 1–86400 秒。' : null,
  };
  const visualError = errors.groups ?? errors.url ?? errors.interval;
  const firstError = errors.name ?? (source === null ? visualError : null);
  function visualConfig(): TemplateConfig {
    const { enabledGroups, ...fields } = draft;
    return {
      ...template,
      ...fields,
      enabledProxyGroups: picked,
      hiddenProxyGroups: [...hidden],
      testUrl: testUrl.trim(),
      testInterval: intervalValue,
    };
  }
  const toVisual = useMutation({
    mutationFn: (next: Section) => validateTemplateApi(JSON.parse(source ?? '')).then((config) => ({ config, next })),
    onSuccess: ({ config, next }) => {
      setSection(next);
      setTemplate(config);
      store.getState().load({ config: { ...config, enabledGroups: config.enabledProxyGroups }, nodes: [] }, null);
      setTestUrl(config.testUrl);
      setTestInterval(String(config.testInterval));
      setSource(null);
    },
  });
  const create = useMutation({
    mutationFn: () => {
      const config = source === null ? visualConfig() : JSON.parse(source);
      const payload = { name: name.trim(), description: description.trim(), config };
      return editing ? updateTemplateApi(base.id, { ...payload, expectedVersion }) : createTemplateApi(payload);
    },
    onSuccess: (template) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.clash.templatesAll });
      void queryClient.invalidateQueries({ queryKey: queryKeys.clash.template(template.id) });
      toast.success(`已保存模板「${template.name}」`);
      onCreated(template);
    },
  });
  const busy = toVisual.isPending || create.isPending;
  const current: Step = source !== null ? '源文件' : section;

  function go(next: Step) {
    if (busy || next === current) return;
    if (next === '源文件') {
      setSource(JSON.stringify(visualConfig(), null, 2));
      return;
    }
    if (next === '分流规则') setVisitedRules(true);
    if (source !== null) toVisual.mutate(next);
    else setSection(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (busy) return;
    if (firstError) {
      if (source === null) setSection(firstError === errors.groups ? '代理分组' : '基本信息');
      return;
    }
    create.mutate();
  }

  function toggle(id: string, on: boolean) {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  }

  const summary: Record<Step, string> = {
    基本信息: name.trim() || '未命名',
    代理分组: `${picked.length} 个内置${customGroups ? ` · ${customGroups} 个自定义` : ''}`,
    分流规则: ruleSets || rules ? `${ruleSets} 个规则集 · ${rules} 条规则` : '沿用分组自带规则',
    源文件: source !== null ? '编辑中' : 'JSON',
  };
  const stepError: Partial<Record<Step, boolean>> = touched
    ? { 基本信息: Boolean(errors.name || errors.url || errors.interval), 代理分组: Boolean(errors.groups) }
    : {};

  return (
    <ComposeForm onSubmit={submit}>
      <div className="shrink-0 border-b border-line-subtle px-5 pb-4">
        <ComposeHeader
          title={editing ? '编辑模板' : '新建模板'}
          description={
            editing
              ? '调整分组、规则与测速设置，保存后使用该模板生成的订阅随之更新。'
              : base.id === BLANK_TEMPLATE_ID
                ? '从空模板开始：按需勾选代理分组、添加分流规则。'
                : `以「${base.name}」为起点复制分组与规则，再按需调整。`
          }
        />
      </div>
      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        <nav
          aria-label="模板编辑区域"
          className="flex shrink-0 gap-1 overflow-x-auto border-line-subtle bg-inset/40 p-2 max-sm:border-b sm:w-52 sm:flex-col sm:border-r sm:p-3"
        >
          {steps.map((step) => {
            const active = current === step.id;
            const invalid = stepError[step.id];
            return (
              <button
                key={step.id}
                type="button"
                aria-current={active ? 'step' : undefined}
                disabled={busy && !active}
                onClick={() => go(step.id)}
                className={cn(
                  'flex min-w-0 shrink-0 pressable items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-50',
                  active ? 'bg-raised shadow-[inset_0_0_0_1px_var(--line)]' : 'hover:bg-hover',
                  step.id === '源文件' && 'sm:mt-auto',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-control transition-colors',
                    active
                      ? 'bg-accent-soft text-accent-text'
                      : 'bg-raised text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
                  )}
                >
                  <HugeiconsIcon icon={step.icon} className="size-3.5" strokeWidth={1.75} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn('flex items-center gap-1.5 text-13', active ? 'font-medium text-fg' : 'text-fg-2')}
                  >
                    {step.id}
                    {invalid && (
                      <span className="size-1.5 rounded-full bg-rose">
                        <span className="sr-only">（有待修正的内容）</span>
                      </span>
                    )}
                  </span>
                  <span className="truncate text-11 text-fg-3 max-sm:hidden" title={summary[step.id]}>
                    {active ? step.hint : summary[step.id]}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        <FormDialogBody className="pt-5">
          <fieldset className="contents" disabled={busy}>
            <div hidden={section !== '基本信息' || source !== null} className="space-y-6">
              <ComposeCard>
                <ComposeTitle
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  placeholder="模板名称，如「家用精简」"
                  aria-label="模板名称"
                  autoFocus
                  aria-invalid={(touched && Boolean(errors.name)) || undefined}
                />
                <ComposeNote
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={500}
                  placeholder="说明适用场景（可选）"
                  aria-label="模板说明"
                />
              </ComposeCard>

              {basePicker}

              <ComposeSection label="测速" help="自动选择、故障转移等代理组按此地址与间隔检测节点延迟。">
                <div className="grid gap-3 rounded-control bg-inset/60 p-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                  <IconInput
                    icon={Link2}
                    type="url"
                    value={testUrl}
                    onChange={(e) => setTestUrl(e.target.value)}
                    placeholder="https://www.gstatic.com/generate_204"
                    aria-label="测速地址"
                    spellCheck={false}
                    inputClassName="font-mono text-12"
                    aria-invalid={(touched && Boolean(errors.url)) || undefined}
                  />
                  <Sentence>
                    <HugeiconsIcon icon={Gauge} className="size-3.5 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
                    <span>每</span>
                    <InlineInput
                      inputMode="numeric"
                      value={interval}
                      onChange={(e) => setTestInterval(e.target.value.replace(/\D/g, ''))}
                      aria-label="测速间隔（秒）"
                      aria-invalid={(touched && Boolean(errors.interval)) || undefined}
                      className="text-center"
                    />
                    <span>秒测速一次</span>
                    <span className="ml-auto flex items-center gap-1">
                      {INTERVAL_PRESETS.map((value) => (
                        <ChipToggle
                          key={value}
                          pressed={interval === value}
                          onPressedChange={() => setTestInterval(value)}
                        >
                          {Number(value) >= 60 ? `${Number(value) / 60} 分钟` : `${value} 秒`}
                        </ChipToggle>
                      ))}
                    </span>
                  </Sentence>
                </div>
              </ComposeSection>
            </div>

            {source !== null ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <ComposeCard>
                  <ComposeTitle
                    aria-label="模板名称"
                    placeholder="模板名称"
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    aria-invalid={(touched && Boolean(errors.name)) || undefined}
                  />
                </ComposeCard>
                <ComposeSection
                  label="模板配置（JSON）"
                  help="切回其他区域时会校验并载入这里的内容；校验失败时停留在源文件。"
                >
                  <CodeEditor
                    value={source}
                    onChange={(text) => {
                      setSource(text);
                      toVisual.reset();
                      create.reset();
                    }}
                    readOnly={busy}
                    language="plaintext"
                    height={440}
                    ariaLabel="模板 JSON 源文件"
                  />
                </ComposeSection>
              </div>
            ) : (
              <>
                <div hidden={section !== '代理分组'} className="space-y-6">
                  <ComposeSection
                    label="内置分组"
                    help="每个代理组带有对应的分流规则。核心组决定节点选择与兜底流量，通常应保留。"
                    aside={
                      meta.data && (
                        <span className="flex items-center gap-1">
                          <span className="mr-1 text-12 text-fg-3 tnum">
                            已选 {picked.length} / {modules.length}
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={!changedFromBase}
                            onClick={() => setSelected(new Set(base.config.enabledProxyGroups))}
                          >
                            <HugeiconsIcon aria-hidden="true" icon={RotateCcw} strokeWidth={1.75} />
                            恢复起点
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setSelected(new Set(modules.map((m) => m.id)))}
                          >
                            全选
                          </Button>
                        </span>
                      )
                    }
                  >
                    {meta.isError ? (
                      <Notice
                        tone="error"
                        action={
                          <Button size="xs" variant="outline" onClick={() => void meta.refetch()}>
                            重试
                          </Button>
                        }
                      >
                        {meta.error.message}
                      </Notice>
                    ) : !meta.data ? (
                      <LoadingBlock label="正在加载代理组…" className="min-h-28" />
                    ) : (
                      <div className="flex flex-col gap-3">
                        {(missingCore.length > 0 || (touched && errors.groups)) && (
                          <Notice tone={errors.groups ? 'error' : 'warn'}>
                            {errors.groups ??
                              `未选核心组 ${missingCore.map((m) => m.name).join('、')}，生成的订阅可能无法正常分流。`}
                          </Notice>
                        )}
                        {groupByCategory(modules).map(([category, items]) => {
                          const on = items.filter((m) => selected.has(m.id)).length;
                          return (
                            <fieldset
                              key={category}
                              className="flex min-w-0 flex-col rounded-control bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
                            >
                              <legend className="sr-only">{moduleCategoryLabels[category] ?? category}</legend>
                              <div className="flex items-center gap-2 border-b border-line-subtle py-1.5 pr-1.5 pl-3">
                                <span aria-hidden="true" className="text-12 font-medium text-fg-2">
                                  {moduleCategoryLabels[category] ?? category}
                                </span>
                                <span className="text-11 text-fg-3 tnum">
                                  {on}/{items.length}
                                </span>
                                <span className="flex-1" />
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="text-fg-3"
                                  onClick={() => {
                                    const next = new Set(picked);
                                    for (const m of items) {
                                      if (on === items.length) next.delete(m.id);
                                      else next.add(m.id);
                                    }
                                    setSelected(next);
                                  }}
                                >
                                  {on === items.length ? '清空本类' : '全选本类'}
                                </Button>
                              </div>
                              <div className="grid gap-0.5 p-1 sm:grid-cols-2">
                                {items.map((m) => (
                                  <ModuleToggle
                                    key={m.id}
                                    module={m}
                                    on={selected.has(m.id)}
                                    onChange={(value) => toggle(m.id, value)}
                                  />
                                ))}
                              </div>
                            </fieldset>
                          );
                        })}
                      </div>
                    )}
                  </ComposeSection>
                  {meta.data && <TemplateGroups store={store} modules={modules} />}
                </div>
                <div hidden={section !== '分流规则'} className="space-y-6">
                  {section === '分流规则' &&
                    !meta.data &&
                    (meta.isError ? (
                      <Notice
                        tone="error"
                        action={
                          <Button size="xs" variant="outline" onClick={() => void meta.refetch()}>
                            重试
                          </Button>
                        }
                      >
                        {meta.error.message}
                      </Notice>
                    ) : (
                      <LoadingBlock label="正在加载规则类型…" />
                    ))}
                  {visitedRules && meta.data && (
                    <RuleEditorContext.Provider value={store}>
                      <ComposeSection
                        label="仓库规则"
                        help="搜索 MetaCubeX/meta-rules-dat 中的域名或 IP 规则集，选择目标代理组后添加。"
                      >
                        <RulesLibrary browse />
                      </ComposeSection>
                      <ComposeSection label="自定义规则">
                        <ManualRules />
                      </ComposeSection>
                    </RuleEditorContext.Provider>
                  )}
                </div>
              </>
            )}
          </fieldset>
        </FormDialogBody>
      </div>
      <FormDialogFooter
        message={editing ? undefined : `起点：${base.name}`}
        error={toVisual.error?.message || (touched && firstError) || create.error?.message}
      >
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={create.isPending}>
          取消
        </Button>
        <Button variant="primary" type="submit" size="sm" disabled={busy}>
          {create.isPending ? '保存中…' : editing ? '保存模板' : '创建模板'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}

/** Create a template online, starting from an existing one. */
export function TemplateCreateDialog({
  open,
  onOpenChange,
  builtin,
  mine,
  initialBase,
  editing,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  builtin: TemplateSummary[];
  mine: TemplateSummary[];
  /** Template to start from; defaults to the standard builtin. */
  initialBase?: string;
  editing?: boolean;
  onCreated: (template: TemplateSummary) => void;
}) {
  const fallback = builtin.find((t) => t.id === 'builtin-standard')?.id ?? builtin[0]?.id ?? mine[0]?.id;
  const start = initialBase ?? fallback;
  // 关闭退场时表单与起始模板留在原处（避免闪成空框），每次打开换新 key 重新开始
  const session = useOpenSession(open);
  const shownStart = useRetained(open ? start : null);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <FormDialogContent className="h-[min(52rem,calc(100dvh-32px))] sm:max-w-5xl">
        {/* Remount per opening so every draft starts clean. */}
        {session > 0 && shownStart && (
          <CreateForm
            key={session}
            builtin={builtin}
            mine={mine}
            editing={editing}
            initialBase={shownStart}
            onClose={() => onOpenChange(false)}
            onCreated={(template) => {
              onOpenChange(false);
              onCreated(template);
            }}
          />
        )}
      </FormDialogContent>
    </DialogRoot>
  );
}
