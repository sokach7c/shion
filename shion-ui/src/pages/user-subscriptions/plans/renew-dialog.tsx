import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Monogram } from '@/components/display/monogram';
import {
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  FieldCell,
  FieldStrip,
  Sentence,
  SubmitKbd,
} from '@/components/form/compose';
import { ChipToggle, FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { DAY, isInt, type ProxyPlan, type ProxyUser, type UserPlan } from '@/services/plans/model';
import { planActions } from '@/services/plans/queries';
import { hueOf, initialsOf } from '@/utils/avatar';
import { errorMessage } from '@/utils/errors';
import { formatDateTime } from '@/utils/format';

/** 续期：正数延长、负数缩短有效期。 */
export function RenewDialog({
  target,
  onOpenChange,
}: {
  target: {
    user: ProxyUser;
    assignment: UserPlan;
    plan?: ProxyPlan;
  } | null;
  onOpenChange: (open: boolean) => void;
}) {
  // 关闭退场时保留表单，避免弹窗闪成空框
  const shown = useRetained(target);
  return (
    <DialogRoot open={target !== null} onOpenChange={onOpenChange}>
      <FormDialogContent className="sm:max-w-120">
        {shown && <RenewForm key={shown.assignment.id} {...shown} onDone={() => onOpenChange(false)} />}
      </FormDialogContent>
    </DialogRoot>
  );
}
function RenewForm({
  user,
  assignment,
  plan,
  onDone,
}: {
  user: ProxyUser;
  assignment: UserPlan;
  plan?: ProxyPlan;
  onDone: () => void;
}) {
  const [days, setDays] = useState<number | null>(plan?.cycle_days ?? 30);
  const [text, setText] = useState(String(plan?.cycle_days ?? 30));
  const [error, setError] = useState<string | null>(null);
  const { mutate: renew, isPending: saving } = useMutation({
    mutationFn: (value: number) => planActions.renew(assignment.id, value),
    onSuccess: () => onDone(),
    onError: (reason) => setError(errorMessage(reason, '续期失败')),
  });
  const current = Date.parse(assignment.expires_at);
  const expired = current <= Date.now();
  const valid = days !== null && isInt(days, -36500, 36500) && days !== 0;
  // 延长时已到期的分配从当前时间起算；缩短始终以原到期时间为准。
  const base = days !== null && days > 0 ? Math.max(Date.now(), current) : current;
  const next = valid ? new Date(base + days * DAY) : null;
  const shortened = valid && days < 0;
  const nextExpired = next ? next.getTime() <= Date.now() : false;
  const left = Math.ceil((current - Date.now()) / DAY);
  const presets = [...new Set([plan?.cycle_days ?? 30, 7, 30, 90, 365])].sort((a, b) => a - b);
  const formatted = (value: number | Date) => formatDateTime(value);
  function choose(value: number) {
    setDays(value);
    setText(String(value));
    setError(null);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return setError('请输入 -36500 至 36500 的非零整数。');
    if (!saving && days !== null) renew(days);
  }
  return (
    <ComposeForm onSubmit={submit}>
      <FormDialogBody>
        <ComposeHeader title="调整有效期" description="正数延长、负数缩短；已到期的分配延长时从当前时间起算。" />

        <div className="flex items-center gap-3 rounded-control bg-inset px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <Monogram
            label={user.username}
            initials={initialsOf(user.username)}
            hue={hueOf(user.username)}
            size={32}
            shape="circle"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-13 font-medium text-fg">{user.username}</p>
            <p className={cn('truncate text-12', plan ? 'text-fg-3' : 'text-rose')}>{plan?.name ?? '套餐已删除'}</p>
          </div>
          <span
            className={cn(
              'shrink-0 rounded-xs px-1.5 py-0.5 text-11 tnum',
              expired ? 'bg-rose/10 text-rose' : left <= 7 ? 'bg-amber/12 text-amber' : 'bg-teal/10 text-teal',
            )}
          >
            {expired ? '已到期' : `剩 ${left} 天`}
          </span>
        </div>

        <ComposeSection label="调整天数">
          <Sentence>
            <span>延长</span>
            {presets.map((value) => (
              <ChipToggle key={value} pressed={days === value} onPressedChange={() => choose(value)}>
                {value} 天
              </ChipToggle>
            ))}
          </Sentence>
          <FieldStrip className="grid-cols-1">
            <FieldCell
              label="自定义天数（负数缩短）"
              unit="天"
              inputMode="numeric"
              value={text}
              autoFocus
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                const value = event.target.value.trim();
                setText(value);
                setDays(/^-?\d+$/.test(value) ? Number(value) : null);
                setError(null);
              }}
            />
          </FieldStrip>
        </ComposeSection>

        <ComposeSection label="调整结果">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-control bg-inset/50 p-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <div className="min-w-0">
              <p className="text-11 text-fg-3">当前到期</p>
              <p className={cn('mt-0.5 truncate text-13 tnum', expired ? 'text-rose' : 'text-fg-2')}>
                {formatted(current)}
              </p>
            </div>
            <span
              className={cn(
                'rounded-pill px-2 py-0.5 text-11 font-medium tnum',
                !valid
                  ? 'bg-inset text-fg-3'
                  : shortened
                    ? 'bg-amber/12 text-amber'
                    : 'bg-accent-soft text-accent-text',
              )}
            >
              {valid ? `${days !== null && days > 0 ? '+' : ''}${days} 天 →` : '→'}
            </span>
            <div className="min-w-0 text-right">
              <p className="text-11 text-fg-3">调整后</p>
              <p className={cn('mt-0.5 truncate text-13 font-medium tnum', nextExpired ? 'text-rose' : 'text-fg')}>
                {next ? formatted(next) : '—'}
              </p>
            </div>
          </div>
          {expired && days !== null && days > 0 && <p className="text-12 text-fg-3">当前已到期，延长从现在起算。</p>}
          {nextExpired && <p className="text-12 text-amber">调整后仍处于到期状态，套餐授权将被拒绝。</p>}
        </ComposeSection>
      </FormDialogBody>
      <FormDialogFooter error={error} message="续期不会重置已用量，订阅 UUID 保持不变。">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          取消
        </Button>
        <Button variant="primary" type="submit" size="sm" disabled={saving || !valid}>
          确认调整
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}
