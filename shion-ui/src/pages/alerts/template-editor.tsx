import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getAlertTemplatesApi, previewAlertTemplatesApi } from '@/apis/alerts';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import type { AlertTemplates } from '@/services/alerts/model';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

function useTemplateMetadata() {
  return useQuery({
    queryKey: queryKeys.alerts.templates,
    queryFn: ({ signal }) => getAlertTemplatesApi(signal),
    staleTime: Infinity,
  });
}

const templateLabels = {
  trigger_title: '触发标题',
  trigger_body: '触发正文',
  recovery_title: '恢复标题',
  recovery_body: '恢复正文',
} as const;

export function TemplateEditor({
  value,
  onChange,
}: {
  value: AlertTemplates | null;
  onChange: (value: AlertTemplates) => void;
}) {
  const templates = value ?? {};
  const metadata = useTemplateMetadata();
  const [filled, setFilled] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    snapshot: string;
    phase: string;
    title?: string;
    body?: string;
    error?: string;
  } | null>(null);
  const snapshot = JSON.stringify(templates);
  const visiblePreview = preview?.snapshot === snapshot ? preview : null;

  const mutation = useMutation({
    mutationFn: ({ phase }: { phase: 'trigger' | 'recovery'; snapshot: string }) =>
      previewAlertTemplatesApi(templates, phase),
    onSuccess: (result, { phase, snapshot }) => setPreview({ snapshot, phase, ...result }),
    onError: (error, { phase, snapshot }) =>
      setPreview({ snapshot, phase, error: errorMessage(error, '模板预览失败') }),
  });
  const pending = mutation.isPending;

  function render(phase: 'trigger' | 'recovery') {
    if (pending) return;
    setPreview(null);
    mutation.mutate({ phase, snapshot });
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-12 text-fg-3">各项留空使用默认内容，用于 Bark。预览使用示例数据，不发送通知。</p>
      {metadata.isError && (
        <p role="alert" className="text-12 text-rose">
          变量说明加载失败{' '}
          <Button type="button" variant="ghost" size="xs" onClick={() => void metadata.refetch()}>
            重试
          </Button>
        </p>
      )}
      {(['trigger', 'recovery'] as const).map((phase) => (
        <div key={phase} className="flex flex-col gap-3">
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Input inside is the labelled control */}
          <label className="flex flex-col gap-1.5 text-12 text-fg-2">
            {phase === 'trigger' ? '触发标题' : '恢复标题'}
            <Input
              maxLength={500}
              value={templates[`${phase}_title`] ?? ''}
              placeholder={metadata.data?.defaults[`${phase}_title`] ?? '留空使用默认标题'}
              onChange={(e) => onChange({ ...templates, [`${phase}_title`]: e.target.value })}
            />
          </label>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Textarea inside is the labelled control */}
          <label className="flex flex-col gap-1.5 text-12 text-fg-2">
            {phase === 'trigger' ? '触发正文' : '恢复正文'}
            <Textarea
              rows={4}
              maxLength={8000}
              className="font-mono"
              value={templates[`${phase}_body`] ?? ''}
              placeholder={metadata.data?.defaults[`${phase}_body`] ?? '留空使用默认正文'}
              onChange={(e) => onChange({ ...templates, [`${phase}_body`]: e.target.value })}
            />
          </label>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={
            !metadata.data ||
            pending ||
            Object.keys(templateLabels).every((key) => templates[key as keyof AlertTemplates]?.trim())
          }
          onClick={() => {
            if (!metadata.data) return;
            const next = { ...templates };
            for (const key of Object.keys(templateLabels) as (keyof AlertTemplates)[]) {
              if (!next[key]?.trim()) next[key] = metadata.data.defaults[key] ?? '';
            }
            onChange(next);
            setFilled(JSON.stringify(next));
            setPreview(null);
          }}
        >
          填入默认示例
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => render('trigger')}>
          预览触发通知
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => render('recovery')}>
          预览恢复通知
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            onChange({});
            setPreview(null);
          }}
        >
          恢复默认模板
        </Button>
      </div>
      {filled === snapshot && (
        <p role="status" className="text-12 text-fg-3">
          默认示例已填入空白项，可修改后保存规则。
        </p>
      )}
      {pending && (
        <p role="status" className="text-12 text-fg-3">
          正在渲染示例…
        </p>
      )}
      {visiblePreview &&
        (visiblePreview.error ? (
          <p role="alert" className="text-12 text-rose">
            {visiblePreview.error}
          </p>
        ) : (
          <div role="status" className="min-w-0 rounded-control bg-inset p-3 text-12">
            <p className="mb-2 text-fg-3">{visiblePreview.phase === 'trigger' ? '触发' : '恢复'}通知示例</p>
            <p className="font-medium break-words whitespace-pre-wrap">{visiblePreview.title}</p>
            <p className="mt-2 break-words whitespace-pre-wrap">{visiblePreview.body}</p>
          </div>
        ))}
      <details className="text-12">
        <summary className="cursor-pointer text-fg-2">Jinja2 变量与语法</summary>
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-fg-3">
            支持变量、if / elif / else、比较、and / or / not，以及 upper、lower、trim、default
            过滤器。变量均为文本；不支持循环、函数调用、属性访问或模板引用。标题输出最多 200 字符，正文最多 10000 字符。
          </p>
          <pre className="rounded-control bg-inset p-3 break-words whitespace-pre-wrap">
            {
              '【{{ status_label }}】{{ client_name }}\n{{ rule_name }}\n{% if status == "recovery" %}恢复值：{{ recovery_value_display }}\n持续：{{ duration_display }}\n恢复时间：{{ recovered_at_display }}{% else %}当前值：{{ value_display }}\n触发条件：{{ condition_display }}\n触发时间：{{ triggered_at_display }}{% endif %}'
            }
          </pre>
          {metadata.isPending && <LoadingText>正在加载变量…</LoadingText>}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
            {Object.entries(metadata.data?.variables ?? {}).map(([name, description]) => (
              <div key={name} className="contents">
                <dt className="font-mono">{name}</dt>
                <dd className="text-fg-3">{description}</dd>
              </div>
            ))}
          </dl>
          <p className="text-fg-3">
            模板随新告警事件保存快照；已有事件继续使用触发时的模板。真实数据渲染失败时改用默认通知，避免漏报。
          </p>
        </div>
      </details>
    </div>
  );
}
