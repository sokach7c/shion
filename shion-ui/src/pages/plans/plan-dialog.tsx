import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeNote,
  ComposeSection,
  ComposeTitle,
  InlineInput,
  Sentence,
  StatusToggle,
  SubmitKbd,
} from '@/components/form/compose';
import { ChipToggle, FormDialogFooter, SuggestInput } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { LimitFields } from '@/features/subscription/limit-fields';
import { PlanConflict } from '@/features/subscription/plan-conflict';
import { useFormClose } from '@/hooks/use-form-close';
import { draftError, limitFields, limitsDraft, toOverrides } from '@/services/plans/limits';
import { defaultLimits, digitsOnly, isInt, type ProxyPlan, resolveLimits } from '@/services/plans/model';
import { planActions, usePlans } from '@/services/plans/queries';
import { errorMessage } from '@/utils/errors';

const cyclePresets = [30, 90, 180, 365];

/** 新增 / 编辑套餐（居中表单弹窗）：名称与描述为主输入，周期、计费与重置用句式行内联填写。入站在「管理入站」中配置。 */
export function PlanDialog({
  plan: latest,
  onReload,
  onClose,
  onSaved,
}: {
  plan?: ProxyPlan;
  onReload: () => void;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const [plan] = useState(latest);
  const { plans } = usePlans().data;
  const groups = [...new Set(plans.map((item) => item.group_name).filter(Boolean))];
  const [name, setName] = useState(plan?.name ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [group, setGroup] = useState(plan?.group_name ?? '');
  const [favorite, setFavorite] = useState(plan?.is_favorite ?? false);
  const [days, setDays] = useState(String(plan?.cycle_days ?? 30));
  const [limits, setLimits] = useState(() => limitsDraft(plan ?? defaultLimits));
  const [isReset, setIsReset] = useState(plan?.is_reset ?? true);
  const [resetDay, setResetDay] = useState(String(plan?.reset_day ?? 1));
  const [invalid, setInvalid] = useState<{ field?: 'name' | 'group' | 'days' | 'reset'; message: string } | null>(null);
  const bad = (field: NonNullable<typeof invalid>['field']) => (invalid?.field === field ? true : undefined);
  const touch = () => setInvalid(null);
  const {
    mutate: save,
    isPending: saving,
    error: saveError,
  } = useMutation({
    mutationFn: (payload: Parameters<typeof planActions.savePlan>[1]) =>
      planActions.savePlan(plan?.id ?? null, payload, plan?.updated_at),
    onError: (error) => setInvalid({ message: errorMessage(error, '保存失败') }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    const cycle = Number(days);
    const day = Number(resetDay);
    const issue: typeof invalid =
      !trimmed || trimmed.length > 120
        ? { field: 'name', message: '请填写套餐名称（1–120 字）。' }
        : description.length > 2000
          ? { message: '描述最多 2000 字。' }
          : group.trim().length > 120
            ? { field: 'group', message: '分组名称最多 120 字。' }
            : !isInt(cycle, 1, 36500)
              ? { field: 'days', message: '有效天数需为 1–36500 的整数。' }
              : isReset && !isInt(day, 1, 31)
                ? { field: 'reset', message: '每月重置日需为 1–31 的整数。' }
                : null;
    if (issue) return setInvalid(issue);
    if (limitFields.some((field) => limits[field.key] === ''))
      return setInvalid({ message: '请填写全部默认限额与倍率。' });
    const limitError = draftError(limits);
    if (limitError) return setInvalid({ message: limitError });
    if (saving) return;
    save(
      {
        name: trimmed,
        description: description.trim(),
        group_name: group.trim(),
        is_favorite: favorite,
        cycle_days: cycle,
        is_reset: isReset,
        reset_day: isReset ? day : (plan?.reset_day ?? 1),
        ...resolveLimits(defaultLimits, toOverrides(limits)),
        inbounds: plan?.inbounds ?? [],
      },
      {
        onSuccess: (saved) => {
          onSaved?.(saved);
          onClose();
        },
      },
    );
  }

  const close = useFormClose({ name, description, group, favorite, days, limits, isReset, resetDay }, saving, onClose);
  return (
    <DialogRoot open onOpenChange={(open) => !open && void close()}>
      <FormDialogContent className="sm:max-w-140">
        <ComposeForm onSubmit={submit}>
          <FormDialogBody>
            <ComposeHeader
              title={plan ? `编辑 ${plan.name}` : '新增套餐'}
              description="在「管理入站」中选择可用入站，并按需单独覆盖默认值。"
            />

            <div className="flex flex-col gap-2">
              <Sentence>
                <span>分组</span>
                <SuggestInput
                  value={group}
                  onChange={(next) => {
                    setGroup(next);
                    touch();
                  }}
                  suggestions={groups}
                  createHint={(text) => `新建分组「${text}」`}
                  emptyHint="还没有分组，输入名称即可新建"
                  maxLength={120}
                  placeholder="未分组"
                  aria-label="分组"
                  aria-invalid={bad('group')}
                  className="w-36"
                />
                <StatusToggle
                  checked={favorite}
                  onCheckedChange={setFavorite}
                  label="推荐套餐（置顶并突出显示）"
                  on="推荐"
                  off="普通"
                  className="ml-auto"
                />
              </Sentence>
              <ComposeCard>
                <ComposeTitle
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    touch();
                  }}
                  maxLength={120}
                  placeholder="套餐名称，例如 亚太标准"
                  aria-label="套餐名称"
                  aria-invalid={bad('name')}
                  autoFocus
                />
                <ComposeNote
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    touch();
                  }}
                  maxLength={2000}
                  placeholder="描述：用途、线路特点（可选）"
                  aria-label="描述"
                />
              </ComposeCard>
            </div>

            <ComposeSection label="有效期" help="分配与续期时的默认时长，修改后不影响已分配的用户。">
              <Sentence>
                {cyclePresets.map((value) => (
                  <ChipToggle
                    key={value}
                    pressed={days === String(value)}
                    onPressedChange={() => {
                      setDays(String(value));
                      touch();
                    }}
                  >
                    {value} 天
                  </ChipToggle>
                ))}
                <span className="text-fg-4" aria-hidden>
                  /
                </span>
                <InlineInput
                  inputMode="numeric"
                  value={days}
                  onChange={(e) => {
                    if (!digitsOnly(e.target.value)) return;
                    setDays(e.target.value);
                    touch();
                  }}
                  aria-label="有效天数"
                  aria-invalid={bad('days')}
                  className="w-20 text-center"
                />
                <span>天</span>
              </Sentence>
            </ComposeSection>

            <ComposeSection
              label="每入站默认限额与计费"
              help="每位用户的各入站独立计费。限额填 0 表示不限，计费用量为所选方向的流量乘以倍率。"
            >
              <LimitFields
                draft={limits}
                submitted={!!invalid}
                onChange={(patch) => {
                  setLimits({ ...limits, ...patch });
                  touch();
                }}
              />
            </ComposeSection>

            <ComposeSection
              label="流量重置"
              help="修改重置规则和续期都不会立即清零已用量。"
              aside={
                <StatusToggle
                  checked={isReset}
                  onCheckedChange={(value) => {
                    setIsReset(value);
                    touch();
                  }}
                  label="按月重置流量"
                  on="按月重置"
                  off="不重置"
                />
              }
            >
              {isReset ? (
                <Sentence>
                  <span>每月</span>
                  <InlineInput
                    inputMode="numeric"
                    value={resetDay}
                    onChange={(e) => {
                      if (!digitsOnly(e.target.value)) return;
                      setResetDay(e.target.value);
                      touch();
                    }}
                    aria-label="每月重置日"
                    aria-invalid={bad('reset')}
                    className="w-12 text-center"
                  />
                  <span>日 00:00 UTC 重置已用流量，短月取月末。</span>
                </Sentence>
              ) : (
                <p className="text-13 text-fg-3">已用流量在整个有效期内累计，不自动清零。</p>
              )}
            </ComposeSection>
          </FormDialogBody>
          <PlanConflict error={saveError} onReload={onReload} />
          <FormDialogFooter
            error={invalid?.message}
            message={
              plan
                ? `已关联 ${plan.inbounds.length} 个入站 · 保存后等待探针拉取授权配置`
                : '创建后在「管理入站」中关联服务器入站，未关联时不提供访问授权'
            }
          >
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={close}>
              取消
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={saving}>
              {saving ? '保存中…' : plan ? '保存套餐' : '创建套餐'}
              <SubmitKbd />
            </Button>
          </FormDialogFooter>
        </ComposeForm>
      </FormDialogContent>
    </DialogRoot>
  );
}
