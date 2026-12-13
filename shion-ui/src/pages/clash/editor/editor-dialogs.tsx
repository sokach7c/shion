import { LinkIcon, Loading03Icon as Loader2, Upload01Icon as Upload } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { createSubscriptionApi, createTemplateApi, updateSubscriptionApi } from '@/apis/clash';
import { HelpPopover } from '@/components/feedback/help-popover';
import { Notice } from '@/components/feedback/notice';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeNote,
  ComposeTitle,
  Sentence,
  SubmitKbd,
} from '@/components/form/compose';
import { FormDialogFooter, FormField } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { SwitchField } from '@/components/form/option-fields';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SegmentFilter } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { AutoUpdateIntervalField } from '@/features/subscription/auto-update-interval-field';
import { useOpenSession } from '@/hooks/use-dialog-content';
import { SavedSubscriptionLinkPanel } from '@/pages/clash/editor/saved-link-panel';
import { clearStoredDraft } from '@/pages/clash/editor/state/draft-storage';
import { aggregateInfo, savableConfig, subscriptionsKey, templatesKey } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import {
  AUTO_UPDATE_DEFAULT_HOURS,
  AUTO_UPDATE_MIN_HOURS,
  parseIntervalHours,
  type SubscriptionFormat,
} from '@/services/subscription';
import { useAuthStore } from '@/stores/auth';
import { validateCdnPrefix } from '@/utils/cdn';

export function SmartMatchingHelp({ enabled }: { enabled: boolean }) {
  return (
    <HelpPopover label="智能匹配节点说明" contentClassName="w-[320px] bg-overlay p-3 text-12">
      <div className="flex flex-col gap-2">
        <p className="font-medium text-fg">更新时智能匹配节点（当前{enabled ? '已开启' : '已关闭'}）</p>
        <p className="leading-relaxed text-fg-3">
          机场调整节点名称后，自动更新会按服务器、端口与协议把新节点对应回原节点，保留你的改名、删除标记以及分组、中转、监听端口中的引用。
        </p>
        <p className="leading-relaxed text-fg-3">关闭后按节点名称精确匹配，名称变化的节点会被当作新节点。</p>
      </div>
    </HelpPopover>
  );
}

function SubscriptionForm({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const subscription = useEditorStore((s) => s.subscription);
  const dirty = useEditorStore((s) => s.dirty);
  const smartDefault = useEditorStore((s) => s.config.smartNodeMatchingEnabled !== false);
  const cdn = useEditorStore((s) => s.config.cdn);
  const markSaved = useEditorStore((s) => s.markSaved);
  // 首次创建成功后 subscription 会被写入，文案以打开时的状态为准
  const [editing] = useState(subscription !== null);
  const [name, setName] = useState(subscription?.name ?? '');
  const [smart, setSmart] = useState(smartDefault);
  const [auto, setAuto] = useState(subscription ? subscription.autoUpdateInterval !== null : false);
  const [hours, setHours] = useState(
    String(subscription?.autoUpdateInterval ? subscription.autoUpdateInterval / 3600 : AUTO_UPDATE_DEFAULT_HOURS),
  );
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [savedFormats, setSavedFormats] = useState<SubscriptionFormat[]>([]);
  const interval = parseIntervalHours(hours);
  const intervalError = auto && 'error' in interval ? interval.error : undefined;
  const cdnError = cdn ? validateCdnPrefix(cdn.baseUrl, cdn.enabled) || undefined : undefined;

  const save = useMutation({
    mutationFn: async () => {
      const { config, nodes, update } = useEditorStore.getState();
      if (config.smartNodeMatchingEnabled !== smart)
        update(({ config: c }) => ({ config: { ...c, smartNodeMatchingEnabled: smart } }), { history: false });
      const next = savableConfig({ ...config, smartNodeMatchingEnabled: smart });
      const info = aggregateInfo(next);
      const payload = {
        name: name.trim(),
        config: next,
        nodes,
        smartNodeMatchingEnabled: smart,
        ...(Object.keys(info).length ? { subscriptionInfo: info } : {}),
        autoUpdateInterval: auto && 'seconds' in interval ? interval.seconds : null,
      };
      const { revision, session } = useEditorStore.getState();
      const saved = await (subscription
        ? updateSubscriptionApi(subscription.id, { ...payload, expectedVersion: subscription.version })
        : createSubscriptionApi(payload));
      return { saved, revision, session };
    },
    onSuccess: ({ saved, revision, session }) => {
      void queryClient.invalidateQueries({ queryKey: subscriptionsKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.clash.subscription(saved.id) });
      if (useEditorStore.getState().session !== session) return;
      const userId = useAuthStore.getState().user?.id;
      if (userId) clearStoredDraft(userId, subscription?.id ?? null);
      markSaved(
        {
          id: saved.id,
          version: saved.version,
          name: saved.name,
          token: saved.token,
          subscriptionUrl: saved.subscriptionUrl,
          autoUpdateInterval: saved.autoUpdateInterval,
        },
        revision,
      );
      setSavedUrl(saved.subscriptionUrl);
      setSavedFormats(saved.formats);
      if (!subscription) navigate(`/clash/editor/${saved.id}`, { replace: true });
    },
  });

  const submit = () => {
    if (
      !name.trim() ||
      intervalError ||
      cdnError ||
      save.isPending ||
      Object.values(useEditorStore.getState().sourceStatus).some((status) => status.importing)
    )
      return;
    save.mutate();
  };
  const importing = useEditorStore((s) => Object.values(s.sourceStatus).some((status) => status.importing));

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <HugeiconsIcon aria-hidden="true" icon={LinkIcon} className="h-5 w-5 text-accent-text" />
          {savedUrl ? (editing ? '订阅链接已更新' : '订阅链接已生成') : editing ? '更新订阅链接' : '生成订阅链接'}
        </DialogTitle>
        <DialogDescription>
          {savedUrl
            ? '复制下方链接到 Clash 客户端导入使用'
            : editing
              ? '将覆盖该订阅的配置与订阅源，链接保持不变'
              : '生成持久化的订阅链接，支持在 Clash 客户端中自动更新'}
        </DialogDescription>
      </DialogHeader>

      {!savedUrl ? (
        <div className="flex flex-col gap-4 py-4">
          <FormField label="订阅名称">
            <Input
              placeholder="例如：我的配置"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </FormField>
          <div className="rounded-control bg-inset/40 p-3 shadow-[inset_0_0_0_1px_var(--line)]">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-2">
                <p className="text-13 text-fg">更新时智能匹配节点</p>
                <SmartMatchingHelp enabled={smart} />
              </div>
              <Switch checked={smart} onChange={setSmart} aria-label="更新时智能匹配节点" />
            </div>
            <div className="my-3 border-t border-line" />
            <SwitchField
              label="启用自动更新"
              description="开启后服务器会按设定间隔重新拉取导入源"
              checked={auto}
              onCheckedChange={setAuto}
              appearance="plain"
            />
            {auto && (
              <div className="mt-4">
                <AutoUpdateIntervalField
                  hours={hours}
                  onChange={setHours}
                  error={intervalError}
                  description={`最小 ${AUTO_UPDATE_MIN_HOURS} 小时，按创建时间计时`}
                />
              </div>
            )}
          </div>
          {cdnError && (
            <Notice tone="error" title="CDN 加速配置无效">
              {cdnError}请先在右侧「CDN 加速」中修正后再保存。
            </Notice>
          )}
          <Notice tone="warn" title="注意事项">
            <ul className="flex list-disc flex-col gap-1 pl-4">
              <li>配置数据保存在主控数据库中。</li>
              <li>订阅链接相当于访问凭证，请勿公开分享。</li>
              <li>客户端高频拉取订阅会被限流，请合理配置更新间隔。</li>
              {editing ? (
                <>
                  <li>更新将覆盖原订阅配置与订阅源。</li>
                  <li>订阅链接保持不变，无需在客户端重新导入。</li>
                </>
              ) : (
                <li>可以随时在配置管理中删除订阅。</li>
              )}
            </ul>
          </Notice>
        </div>
      ) : (
        <div className="flex flex-col gap-4 py-4">
          <SavedSubscriptionLinkPanel name={name} url={savedUrl} formats={savedFormats} />
          <Notice tone="success" title={editing ? '保存成功' : '创建成功'}>
            {dirty ? '保存期间的新修改仍保留在草稿中，请再次保存。' : '可以在配置管理中管理所有订阅。'}
          </Notice>
        </div>
      )}

      <DialogFooter>
        {!savedUrl ? (
          <>
            <Button variant="outline" onClick={onClose} disabled={save.isPending}>
              取消
            </Button>
            <Button
              variant="strong"
              onClick={submit}
              disabled={!name.trim() || Boolean(intervalError) || Boolean(cdnError) || save.isPending || importing}
              aria-busy={save.isPending || undefined}
            >
              {save.isPending ? (
                <HugeiconsIcon aria-hidden="true" icon={Loader2} className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <HugeiconsIcon aria-hidden="true" icon={LinkIcon} className="mr-2 h-4 w-4" />
              )}
              {editing ? '保存更新' : '生成链接'}
            </Button>
          </>
        ) : (
          <Button variant="strong" onClick={onClose}>
            完成
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

export function SubscriptionLinkDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // 关闭退场时表单留在原处（避免闪成空框），每次打开换新 key 重新开始
  const session = useOpenSession(open);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] sm:max-w-md">
        {session > 0 && <SubscriptionForm key={session} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </DialogRoot>
  );
}

function UploadForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);
  const upload = useMutation({
    mutationFn: () =>
      createTemplateApi({
        name: name.trim(),
        description: description.trim(),
        fromConfig: savableConfig(useEditorStore.getState().config),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: templatesKey('mine') });
      toast.success('模板上传成功');
      onClose();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (name.trim() && !upload.isPending) upload.mutate();
  }
  const invalid = touched && !name.trim();
  return (
    <ComposeForm onSubmit={submit}>
      <FormDialogBody>
        <ComposeHeader
          title="上传模板"
          description="保存配置生成器当前的分组、规则、DNS 与中转设置，不包含节点，可一键应用。"
        />
        <ComposeCard>
          <ComposeTitle
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            placeholder="模板名称，例如 流媒体优化"
            aria-label="模板名称"
            autoFocus
            aria-invalid={invalid || undefined}
          />
          <ComposeNote
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            placeholder="简要说明特点和适用场景（可选）"
            aria-label="模板说明"
            className="min-h-14"
          />
        </ComposeCard>
        <Sentence>
          <span>保存为</span>
          <SegmentFilter
            value="config"
            onChange={() => undefined}
            label="模板类型"
            options={[{ value: 'config', label: '配置模板' }]}
          />
          <span className="text-12 text-fg-3">YAML 模板开发中</span>
        </Sentence>
      </FormDialogBody>
      <FormDialogFooter
        error={invalid ? '请输入模板名称。' : upload.error?.message}
        message="上传后出现在「我的模板」。"
      >
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={upload.isPending}>
          取消
        </Button>
        <Button
          variant="primary"
          type="submit"
          size="sm"
          disabled={upload.isPending}
          aria-busy={upload.isPending || undefined}
        >
          {upload.isPending ? (
            <HugeiconsIcon aria-hidden="true" icon={Loader2} className="animate-spin" />
          ) : (
            <HugeiconsIcon aria-hidden="true" icon={Upload} />
          )}
          {upload.isPending ? '上传中…' : '上传'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}

export function TemplateUploadDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  // 关闭退场时表单留在原处（避免闪成空框），每次打开换新 key 重新开始
  const session = useOpenSession(open);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <FormDialogContent className="sm:max-w-120">
        {session > 0 && <UploadForm key={session} onClose={() => onOpenChange(false)} />}
      </FormDialogContent>
    </DialogRoot>
  );
}
