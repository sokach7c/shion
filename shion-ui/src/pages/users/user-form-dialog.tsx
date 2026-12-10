import {
  AtSignIcon as AtSign,
  Copy01Icon as Copy,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  KeyRoundIcon as KeyRound,
  LockIcon as Lock,
  LockPasswordIcon as LockPassword,
  MagicWand01Icon as MagicWand,
  Mail01Icon as Mail,
  PhoneIcon as Phone,
  ShieldCheckIcon as ShieldCheck,
  UserBlock01Icon as UserBlock,
  UserCheck01Icon as UserCheck,
  UserRoundIcon as UserRound,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import type { User } from '@/apis/auth';
import {
  createUserApi as createUser,
  resetPasswordApi as resetPassword,
  updateUserApi as updateUser,
} from '@/apis/users';
import { UserAvatar } from '@/components/display/user-avatar';
import { Notice } from '@/components/feedback/notice';
import { AvatarPicker } from '@/components/form/avatar-picker';
import { optionChip, optionIdle, optionOn } from '@/components/form/compose';
import { RadioDot } from '@/components/form/controls';
import { Button, IconButton } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { IconInput } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/toast';
import { roleLabels } from '@/constants/users';
import { cn } from '@/lib/utils';
import { BuiltinTag, RoleTag, SelfTag, StatusDot } from '@/pages/users/cells';
import { usersKey } from '@/pages/users/queries';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';
import { copyText } from '@/utils/clipboard';
import { GENERATED_PASSWORD_LENGTH, generatePassword } from '@/utils/password';

export type UserEditing = { mode: 'create' | 'edit' | 'password'; user?: User };

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Field = 'username' | 'password' | 'confirm' | 'email';

const roles: { id: User['role']; icon: typeof ShieldCheck; hint: string }[] = [
  { id: 'user', icon: UserRound, hint: '可查看个人资料、通知与我的订阅' },
  { id: 'admin', icon: ShieldCheck, hint: '可访问全部管理功能' },
];

const strength = [
  { label: '太短', bar: 'bg-rose', text: 'text-rose' },
  { label: '较弱', bar: 'bg-rose', text: 'text-rose' },
  { label: '一般', bar: 'bg-amber', text: 'text-amber' },
  { label: '良好', bar: 'bg-teal', text: 'text-teal' },
  { label: '很强', bar: 'bg-teal', text: 'text-teal' },
] as const;

/** 0 (under 8 characters) to 4, from length and the mix of character classes. */
function passwordScore(value: string) {
  if (value.length < 8) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  let score = 1;
  if (value.length >= 12) score++;
  if (classes >= 3) score++;
  if (value.length >= 16 && classes >= 3) score++;
  return Math.min(score, 4);
}

/** Four-segment strength bar under the password fields; hidden until something is typed. */
function PasswordMeter({ value }: { value: string }) {
  if (!value) return null;
  const score = passwordScore(value);
  const level = strength[score];
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <div aria-hidden="true" className="grid flex-1 grid-cols-4 gap-1">
        {[1, 2, 3, 4].map((step) => (
          <span
            key={step}
            className={cn(
              'h-1 rounded-full transition-colors duration-200',
              step <= Math.max(score, 1) ? level.bar : 'bg-track',
            )}
          />
        ))}
      </div>
      <span className={cn('w-14 shrink-0 text-right text-12 font-medium', level.text)}>
        <span className="sr-only">密码强度：</span>
        {level.label}
      </span>
    </div>
  );
}

/** Section of the form: small heading with an optional note, then its fields. */
function FormSection({
  title,
  note,
  aside,
  children,
}: {
  title: string;
  note?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-6 items-end justify-between gap-3">
        <div className="min-w-0">
          <h3 id={id} className="text-13 font-medium text-fg">
            {title}
          </h3>
          {note && <p className="mt-0.5 text-12 text-pretty text-fg-3">{note}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Labelled field: label (with an optional “选填” mark) above the control, hint below. */
function Field({
  label,
  htmlFor,
  optional,
  hint,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  optional?: boolean;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="flex items-center gap-1.5 text-12 font-medium text-fg-2">
        {label}
        {optional && <span className="font-normal text-fg-4">选填</span>}
      </label>
      {children}
      {hint}
    </div>
  );
}

/** Row in the access list: icon, title + description and a trailing switch. */
function ToggleRow({
  id,
  icon,
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  icon: IconSvgElement;
  title: string;
  description: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3 px-3.5 py-3">
      <span
        aria-hidden="true"
        className={cn(
          'mt-px flex size-7 shrink-0 items-center justify-center rounded-control transition-colors',
          checked
            ? 'bg-accent-soft text-accent-text'
            : 'bg-raised text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        )}
      >
        <HugeiconsIcon icon={icon} className="size-3.5" strokeWidth={1.75} />
      </span>
      <label htmlFor={id} className={cn('flex min-w-0 flex-1 flex-col', !disabled && 'cursor-pointer')}>
        <span className="text-13 font-medium text-fg">{title}</span>
        <span className="mt-0.5 text-12 text-pretty text-fg-3">{description}</span>
      </label>
      <span className="pt-1">
        <Switch id={id} size="md" checked={checked} disabled={disabled} onChange={onChange} />
      </span>
    </div>
  );
}

/** Inset list whose rows are separated by hairlines. */
const insetList =
  'flex min-w-0 flex-col overflow-hidden rounded-control bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)] [&>*+*]:border-t [&>*+*]:border-line-subtle';

function UserForm({ open, editing, onClose }: { open: boolean; editing: UserEditing; onClose: () => void }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const { mode, user } = editing;
  const currentUserId = useAuthStore((state) => state.user?.id);
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState(user?.username ?? '');
  const [nickname, setNickname] = useState(user?.nickname ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [avatar, setAvatar] = useState<string | null>(user?.avatar ?? null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Set while the fields hold an untouched generated password, so the copy hint can show.
  const [generated, setGenerated] = useState(false);
  const [role, setRole] = useState<User['role']>(user?.role ?? 'user');
  const [loginEnabled, setLoginEnabled] = useState(user?.login_enabled ?? false);
  const [enabled, setEnabled] = useState(user?.enabled ?? true);
  const [touched, setTouched] = useState(false);

  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      const profile = { nickname: nickname.trim(), email: email.trim(), phone: phone.trim(), avatar };
      if (mode === 'create')
        return createUser({
          username: username.trim(),
          password,
          role,
          enabled,
          login_enabled: role === 'admin' || loginEnabled,
          ...profile,
        });
      if (!user) throw new Error('用户不存在');
      return mode === 'password'
        ? resetPassword(user.id, password)
        : updateUser(user.id, { role, enabled, login_enabled: role === 'admin' || loginEnabled, ...profile });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: usersKey });
      void client.invalidateQueries({ queryKey: queryKeys.profile });
      // Editing your own account can change your role.
      if (user?.id === useAuthStore.getState().user?.id) void useAuthStore.getState().refreshSession(true);
      toast({
        title: mode === 'create' ? '用户已创建' : mode === 'password' ? '密码已重置' : '用户已保存',
        description: mode === 'create' ? username.trim() : user?.username,
      });
      onClose();
    },
  });

  const needsPassword = mode !== 'edit';
  const hasProfile = mode !== 'password';
  const locked = Boolean(user?.builtin);
  const errors: Partial<Record<Field, string>> = {};
  if (mode === 'create' && !USERNAME_PATTERN.test(username.trim()))
    errors.username = '用户名需为 3–64 位字母、数字、下划线或短横线。';
  if (needsPassword && (password.length < 8 || password.length > 256)) errors.password = '密码长度需为 8–256 位。';
  else if (needsPassword && confirm !== password) errors.confirm = '两次输入的密码不一致。';
  if (hasProfile && email.trim() && !EMAIL_PATTERN.test(email.trim())) errors.email = '邮箱格式不正确。';
  const firstError = Object.values(errors)[0];
  const invalid = (field: Field) => (touched && errors[field] ? true : undefined);
  const errorText = (touched && firstError) || avatarError || save.error?.message;

  function fillGenerated() {
    const next = generatePassword();
    setPassword(next);
    setConfirm(next);
    setShowPassword(true);
    setGenerated(true);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (firstError || avatarBusy || save.isPending) return;
    save.mutate();
  }

  const handle = mode === 'create' ? username.trim() : (user?.username ?? '');
  const self = Boolean(user) && user?.id === currentUserId;
  const displayName = nickname.trim() || handle;
  const title = mode === 'create' ? '新增用户' : mode === 'password' ? '重置密码' : '编辑用户';
  const description =
    mode === 'create'
      ? '创建账号，分别设置账号状态与密码登录权限。'
      : mode === 'password'
        ? '设置新密码，保存后该账号需要重新登录。'
        : '修改资料、角色与登录状态；用户名创建后不可修改。';
  const status =
    mode === 'password'
      ? `${handle} 的现有会话将全部失效。`
      : mode === 'create'
        ? handle
          ? `将以${roleLabels[role]}身份创建 ${handle}${enabled ? '，账号已启用。' : '，账号已停用。'}`
          : '填写用户名与密码即可创建。'
        : '修改角色或状态后，该账号需要重新登录。';

  return (
    <Dialog
      open={open}
      initialFocus={firstFieldRef}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      title={title}
      description={description}
      width={600}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          formRef.current?.requestSubmit();
          return true;
        }
        return undefined;
      }}
      footer={
        <>
          <p
            role={errorText ? 'alert' : undefined}
            aria-live="polite"
            className={cn('mr-auto min-w-0 truncate text-12', errorText ? 'text-rose' : 'text-fg-3')}
            title={errorText || status}
          >
            {errorText || status}
          </p>
          <Button variant="ghost" disabled={save.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            className="pr-2"
            disabled={save.isPending || avatarBusy}
            aria-busy={save.isPending}
          >
            {save.isPending ? '保存中…' : mode === 'create' ? '创建用户' : mode === 'password' ? '重置密码' : '保存'}
            <Kbd variant="on-accent" className="ml-0.5">
              ⌘↵
            </Kbd>
          </Button>
        </>
      }
    >
      <form id={formId} ref={formRef} onSubmit={submit} noValidate className="pb-5">
        <fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-6">
          {/* Identity: avatar (upload target when editing the profile), name, handle and current state. */}
          <div className="flex items-center gap-4 rounded-card bg-inset/60 bg-[radial-gradient(ellipse_70%_120%_at_0%_0%,color-mix(in_oklab,var(--accent)_9%,transparent),transparent_70%)] p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            {hasProfile ? (
              <AvatarPicker
                size={56}
                name={displayName}
                value={avatar}
                onChange={(next) => {
                  setAvatarError(null);
                  setAvatar(next);
                }}
                disabled={save.isPending}
                onBusyChange={setAvatarBusy}
                onError={setAvatarError}
                className="shrink-0"
              />
            ) : (
              <UserAvatar name={displayName || '用户'} src={user?.avatar} size={48} />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="truncate text-16 font-medium text-fg">{displayName || '新用户'}</p>
              <p className="truncate font-mono text-12 text-fg-3">{handle ? `@${handle}` : '填写用户名后显示登录名'}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-12">
                <RoleTag role={role} />
                {locked && <BuiltinTag />}
                {self && <SelfTag />}
                {mode !== 'password' && (
                  <span className="ml-1">
                    <StatusDot enabled={enabled} />
                  </span>
                )}
              </div>
            </div>
          </div>

          {hasProfile && (
            <FormSection title="基本资料">
              <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
                {mode === 'create' ? (
                  <Field
                    label="用户名"
                    htmlFor={`${formId}-username`}
                    hint={
                      <p
                        id={`${formId}-username-help`}
                        className={cn('text-12', invalid('username') ? 'text-rose' : 'text-fg-3')}
                      >
                        3–64 位字母、数字、下划线或短横线。
                      </p>
                    }
                  >
                    <IconInput
                      id={`${formId}-username`}
                      icon={AtSign}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="用于登录，如 alice"
                      aria-invalid={invalid('username')}
                      aria-describedby={`${formId}-username-help`}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={64}
                      className="font-mono text-12"
                      ref={firstFieldRef}
                    />
                  </Field>
                ) : (
                  <Field label="登录名" htmlFor={`${formId}-handle`}>
                    <IconInput
                      id={`${formId}-handle`}
                      icon={AtSign}
                      value={handle}
                      readOnly
                      tabIndex={-1}
                      aria-readonly="true"
                      className="cursor-default font-mono text-12 text-fg-3 hover:shadow-[inset_0_0_0_1px_var(--line)]"
                      trailing={
                        <HugeiconsIcon
                          aria-hidden="true"
                          icon={Lock}
                          className="mr-1.5 size-3.5 text-fg-4"
                          strokeWidth={1.75}
                        />
                      }
                    />
                  </Field>
                )}
                <Field label="昵称" htmlFor={`${formId}-nickname`} optional>
                  <IconInput
                    id={`${formId}-nickname`}
                    icon={UserRound}
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="显示名称"
                    maxLength={32}
                    ref={mode === 'edit' ? firstFieldRef : undefined}
                  />
                </Field>
                <Field label="邮箱" htmlFor={`${formId}-email`} optional>
                  <IconInput
                    id={`${formId}-email`}
                    icon={Mail}
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    aria-invalid={invalid('email')}
                    autoComplete="email"
                    spellCheck={false}
                    maxLength={254}
                  />
                </Field>
                <Field label="电话" htmlFor={`${formId}-phone`} optional>
                  <IconInput
                    id={`${formId}-phone`}
                    icon={Phone}
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="手机号或座机"
                    autoComplete="tel"
                    maxLength={32}
                    className="tnum"
                  />
                </Field>
              </div>
            </FormSection>
          )}

          {needsPassword && (
            <FormSection
              title={mode === 'password' ? '新密码' : '登录密码'}
              note={mode === 'password' ? '保存后该账号的现有会话全部失效。' : undefined}
              aside={
                <Button variant="ghost" size="xs" className="-mb-0.5 text-accent-text" onClick={fillGenerated}>
                  <HugeiconsIcon aria-hidden="true" icon={MagicWand} strokeWidth={1.75} />
                  {generated ? '重新生成' : '自动生成'}
                </Button>
              }
            >
              <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
                <Field label="密码" htmlFor={`${formId}-password`}>
                  <IconInput
                    id={`${formId}-password`}
                    icon={Lock}
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setGenerated(false);
                    }}
                    placeholder="至少 8 位"
                    aria-invalid={invalid('password')}
                    autoComplete="new-password"
                    spellCheck={false}
                    maxLength={256}
                    className={cn(showPassword && 'font-mono text-12')}
                    ref={mode === 'password' ? firstFieldRef : undefined}
                    trailing={
                      <IconButton
                        size="xs"
                        label={showPassword ? '隐藏密码' : '显示密码'}
                        title={showPassword ? '隐藏密码' : '显示密码'}
                        aria-pressed={showPassword}
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        <HugeiconsIcon aria-hidden="true" icon={showPassword ? EyeOff : Eye} strokeWidth={1.5} />
                      </IconButton>
                    }
                  />
                </Field>
                <Field label="确认密码" htmlFor={`${formId}-confirm`}>
                  <IconInput
                    id={`${formId}-confirm`}
                    icon={KeyRound}
                    type={showPassword ? 'text' : 'password'}
                    value={confirm}
                    onChange={(e) => {
                      setConfirm(e.target.value);
                      setGenerated(false);
                    }}
                    placeholder="再次输入密码"
                    aria-invalid={invalid('confirm')}
                    autoComplete="new-password"
                    spellCheck={false}
                    maxLength={256}
                    className={cn(showPassword && 'font-mono text-12')}
                  />
                </Field>
              </div>
              <PasswordMeter value={password} />
              {generated ? (
                <div className="flex items-center gap-2 rounded-control bg-accent-soft py-1 pr-1 pl-2.5 text-12 text-accent-text">
                  <span className="min-w-0 flex-1">
                    已生成 {GENERATED_PASSWORD_LENGTH}{' '}
                    位随机密码（含大小写字母、数字与符号），保存前请复制并安全地交给对方。
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-accent-text"
                    onClick={() => void copyText(password, '密码')}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.75} />
                    复制
                  </Button>
                </div>
              ) : (
                <p className="text-12 text-fg-3">8–256 位；可点击「自动生成」得到高强度的随机密码。</p>
              )}
            </FormSection>
          )}

          {hasProfile && (
            <FormSection title="角色">
              {locked ? (
                <Notice icon={ShieldCheck}>内置管理员，角色与账号状态不可修改。</Notice>
              ) : (
                <div role="radiogroup" aria-label="角色" className="grid gap-2 sm:grid-cols-2">
                  {roles.map(({ id, icon: Icon, hint }) => {
                    const on = role === id;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: 卡片式单选按钮，沿用 button + role=radio 的 ARIA 模式
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => {
                          setRole(id);
                          setLoginEnabled(id === 'admin');
                        }}
                        className={cn(optionChip, 'items-start gap-3 px-3 py-3', on ? optionOn : optionIdle)}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'flex size-8 shrink-0 items-center justify-center rounded-control transition-colors',
                            on ? 'bg-accent text-on-accent' : 'bg-raised text-fg-2 shadow-[0_0_0_1px_var(--line)]',
                          )}
                        >
                          <HugeiconsIcon aria-hidden="true" icon={Icon} className="size-4" strokeWidth={1.75} />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="text-13 font-medium text-fg">{roleLabels[id]}</span>
                          <span className="mt-0.5 text-12 text-pretty text-fg-3">{hint}</span>
                        </span>
                        <RadioDot on={on} />
                      </button>
                    );
                  })}
                </div>
              )}
            </FormSection>
          )}

          {hasProfile && (
            <FormSection title="访问控制">
              <div className={insetList}>
                {!locked && (
                  <ToggleRow
                    id={`${formId}-enabled`}
                    icon={enabled ? UserCheck : UserBlock}
                    title="启用账号"
                    description={
                      enabled
                        ? '账号可使用订阅门户；密码登录由下方开关单独控制。'
                        : '账号停用后所有会话失效，免密门户链接也不可用。'
                    }
                    checked={enabled}
                    onChange={setEnabled}
                  />
                )}
                <ToggleRow
                  id={`${formId}-login-enabled`}
                  icon={LockPassword}
                  title="允许密码登录"
                  description={role === 'admin' ? '管理员必须开启。' : '关闭仅使密码会话失效，不影响免密门户链接。'}
                  checked={role === 'admin' || loginEnabled}
                  disabled={role === 'admin'}
                  onChange={setLoginEnabled}
                />
              </div>
            </FormSection>
          )}
        </fieldset>
      </form>
    </Dialog>
  );
}

/** Create, edit or reset the password of a console account. */
export function UserFormDialog({ editing, onClose }: { editing: UserEditing | null; onClose: () => void }) {
  // Keep the last form mounted while the dialog animates out; each opening starts fresh.
  const [shown, setShown] = useState<{ editing: UserEditing; seq: number } | null>(null);
  if (editing && editing !== shown?.editing) setShown({ editing, seq: (shown?.seq ?? 0) + 1 });
  if (!shown) return null;
  return <UserForm key={shown.seq} open={editing !== null} editing={shown.editing} onClose={onClose} />;
}
