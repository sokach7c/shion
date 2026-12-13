import {
  ArrowRight01Icon as ArrowRight,
  CheckmarkCircle02Icon as CheckCircle,
  ArrowDown01Icon as ChevronDown,
  Copy01Icon as Copy,
  LinkSquare02Icon as ExternalLink,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  GlobeIcon as Globe,
  Loading03Icon as Loader2,
  LockIcon as Lock,
  Mail01Icon as Mail,
  PhoneIcon as Phone,
  SparklesIcon as Sparkles,
  TriangleAlertIcon as TriangleAlert,
  UserRoundIcon as UserRound,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, type KeyboardEvent, useId, useState } from 'react';
import type { AuthSession } from '@/apis/auth';
import { initializeSetupApi } from '@/apis/setup';
import { Notice } from '@/components/feedback/notice';
import { Button, buttonClass } from '@/components/ui/button';
import { FieldLabel, IconInput, Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { browserOrigin, hostDiffersFromCurrent, normalizeOrigin, validateInitializeValues } from '@/pages/setup/origin';
import { useAuthStore } from '@/stores/auth';
import { consoleBase } from '@/utils/base-path';
import { copyText } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';
import { generatePassword } from '@/utils/password';

export function InitializeForm({
  defaultPublicUrl,
  onBusyChange,
}: {
  defaultPublicUrl: string;
  onBusyChange: (busy: boolean) => void;
}) {
  const id = useId();
  const acceptSession = useAuthStore((state) => state.acceptSession);
  const refreshSession = useAuthStore((state) => state.refreshSession);
  const currentOrigin = browserOrigin();

  const [setupToken, setSetupToken] = useState('');
  const [publicUrl, setPublicUrl] = useState(currentOrigin || defaultPublicUrl);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [nickname, setNickname] = useState('超级管理员');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [reveal, setReveal] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [showOptional, setShowOptional] = useState(false);
  const [touched, setTouched] = useState(false);
  const [completed, setCompleted] = useState<{ session: AuthSession; publicUrl: string } | null>(null);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      initializeSetupApi({
        setup_token: setupToken.trim(),
        public_url: normalizeOrigin(publicUrl),
        username: username.trim(),
        nickname: nickname.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
      }),
    onMutate: () => onBusyChange(true),
    onSuccess: (session) => {
      const normalized = normalizeOrigin(publicUrl);
      if (hostDiffersFromCurrent(normalized)) {
        setCompleted({ session, publicUrl: normalized });
        return;
      }
      acceptSession(session);
    },
    onError: () => onBusyChange(false),
  });

  const errors = validateInitializeValues({
    setupToken,
    publicUrl,
    username,
    nickname,
    email,
    phone,
    password,
    confirmPassword,
  });
  const firstError = Object.values(errors)[0] ?? null;
  const hasOptionalError = Boolean(errors.nickname || errors.email);

  const trackCapsLock = (event: KeyboardEvent<HTMLInputElement>) =>
    setCapsLock(event.getModifierState?.('CapsLock') ?? false);

  function fillGeneratedPassword() {
    const next = generatePassword();
    setPassword(next);
    setConfirmPassword(next);
    setReveal(true);
    setGenerated(true);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (hasOptionalError) setShowOptional(true);
    if (firstError || mutation.isPending) return;
    mutation.mutate();
  }

  if (completed) {
    return (
      <div className="flex flex-col gap-4 rounded-card bg-raised p-5 shadow-[var(--elev-panel)]">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-teal-soft text-teal">
            <HugeiconsIcon icon={CheckCircle} className="size-4.5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-15 font-medium text-fg">初始化已完成</h2>
            <p className="mt-1 text-12 leading-relaxed text-fg-3">
              已创建管理员 <span className="font-mono text-fg-2">{completed.session.user.username}</span>，公共访问地址
              已设为 <span className="font-mono break-all text-fg-2">{completed.publicUrl}</span>。
            </p>
          </div>
        </div>
        <Notice tone="info" title="公共地址与当前域名不同">
          建议直接打开新地址登录控制台，确保后续回调与 Cookie 域名一致。
        </Notice>
        <div className="flex flex-col gap-2">
          <a
            href={`${completed.publicUrl}${consoleBase}/login`}
            className={cn(buttonClass({ variant: 'primary', size: 'lg' }), 'w-full gap-1.5')}
          >
            打开新地址登录
            <HugeiconsIcon icon={ExternalLink} strokeWidth={1.75} aria-hidden="true" />
          </a>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => acceptSession(completed.session)}
          >
            在当前地址继续进入
          </Button>
        </div>
      </div>
    );
  }

  const alreadyInitialized = (mutation.error as { code?: string } | null)?.code === 'already_initialized';
  const displayError =
    (touched && firstError) || (mutation.error ? errorMessage(mutation.error, '初始化失败，请稍后重试。') : null);
  const disabled = mutation.isPending;
  const invalid = (field: keyof typeof errors) => (touched && errors[field] ? true : undefined);
  const optionalExpanded = showOptional || (touched && hasOptionalError);

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div>
        <FieldLabel htmlFor={`${id}-setup-token`}>部署引导 Token</FieldLabel>
        <Input
          id={`${id}-setup-token`}
          type="password"
          autoComplete="off"
          value={setupToken}
          maxLength={128}
          disabled={disabled}
          onChange={(event) => setSetupToken(event.target.value)}
          placeholder="查看服务器数据目录的 setup.token 或 logs/shion.log"
        />
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor={`${id}-url`} className="text-12 font-medium text-fg-2">
            公共访问地址
          </label>
          {currentOrigin && normalizeOrigin(publicUrl) !== currentOrigin && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => setPublicUrl(currentOrigin)}
              className="text-12 font-medium text-accent-text hover:underline disabled:opacity-50"
            >
              填入当前地址
            </button>
          )}
        </div>
        <IconInput
          id={`${id}-url`}
          icon={Globe}
          fieldSize="lg"
          value={publicUrl}
          onChange={(e) => setPublicUrl(e.target.value)}
          placeholder="https://panel.example.com"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          disabled={disabled}
          aria-invalid={invalid('publicUrl')}
        />
        <p className="mt-1.5 text-11 text-fg-3">用于生成 Agent 安装命令与订阅链接，后续可在系统设置修改。</p>
      </div>

      <div>
        <FieldLabel htmlFor={`${id}-username`}>管理员用户名</FieldLabel>
        <IconInput
          id={`${id}-username`}
          icon={UserRound}
          fieldSize="lg"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          placeholder="admin"
          disabled={disabled}
          aria-invalid={invalid('username')}
        />
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor={`${id}-password`} className="text-12 font-medium text-fg-2">
            密码（至少 8 位）
          </label>
          <div className="flex items-center gap-2.5">
            {generated && password && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => void copyText(password, '管理员密码')}
                className="inline-flex items-center gap-1 text-12 text-fg-3 transition-colors hover:text-fg disabled:opacity-50"
              >
                <HugeiconsIcon icon={Copy} className="size-3" strokeWidth={1.75} aria-hidden="true" />
                复制
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={fillGeneratedPassword}
              className="inline-flex items-center gap-1 text-12 font-medium text-accent-text hover:underline disabled:opacity-50"
            >
              <HugeiconsIcon icon={Sparkles} className="size-3" strokeWidth={1.75} aria-hidden="true" />
              生成强密码
            </button>
          </div>
        </div>
        <IconInput
          id={`${id}-password`}
          icon={Lock}
          fieldSize="lg"
          type={reveal ? 'text' : 'password'}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setGenerated(false);
          }}
          onKeyDown={trackCapsLock}
          onKeyUp={trackCapsLock}
          onBlur={() => setCapsLock(false)}
          autoComplete="new-password"
          maxLength={256}
          placeholder="输入管理员密码"
          disabled={disabled}
          aria-invalid={invalid('password')}
          trailing={
            <button
              type="button"
              aria-label={reveal ? '隐藏密码' : '显示密码'}
              aria-pressed={reveal}
              title={reveal ? '隐藏密码' : '显示密码'}
              onClick={() => setReveal((v) => !v)}
              className="inline-flex size-7 pressable items-center justify-center rounded-pill text-fg-3 outline-none hover:bg-hover hover:text-fg [&_svg]:size-3.5"
            >
              <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} strokeWidth={1.75} />
            </button>
          }
        />
        <p
          aria-live="polite"
          className={cn(
            'flex items-center gap-1.5 overflow-hidden text-12 text-amber transition-[height,opacity,margin] duration-150',
            capsLock ? 'mt-1.5 h-4 opacity-100' : 'h-0 opacity-0',
          )}
        >
          {capsLock && (
            <>
              <HugeiconsIcon icon={TriangleAlert} className="size-3" strokeWidth={2} aria-hidden="true" />
              大写锁定已开启
            </>
          )}
        </p>
      </div>

      <div>
        <FieldLabel htmlFor={`${id}-confirm`}>确认密码</FieldLabel>
        <IconInput
          id={`${id}-confirm`}
          icon={Lock}
          fieldSize="lg"
          type={reveal ? 'text' : 'password'}
          value={confirmPassword}
          onChange={(e) => {
            setConfirmPassword(e.target.value);
            setGenerated(false);
          }}
          onKeyDown={trackCapsLock}
          onKeyUp={trackCapsLock}
          onBlur={() => setCapsLock(false)}
          autoComplete="new-password"
          maxLength={256}
          placeholder="再次输入密码"
          disabled={disabled}
          aria-invalid={invalid('confirmPassword')}
        />
      </div>

      <div className="border-t border-line-subtle pt-3">
        <button
          type="button"
          aria-expanded={optionalExpanded}
          onClick={() => setShowOptional((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-control py-1 text-left text-12 text-fg-3 transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <span>更多账号资料（昵称、邮箱、手机号）</span>
          <HugeiconsIcon
            icon={ChevronDown}
            className={cn('size-3.5 transition-transform duration-150', optionalExpanded && 'rotate-180')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>

        {optionalExpanded && (
          <div className="mt-3 flex rise-in flex-col gap-3">
            <div>
              <FieldLabel htmlFor={`${id}-nickname`}>昵称</FieldLabel>
              <IconInput
                id={`${id}-nickname`}
                icon={UserRound}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                maxLength={32}
                placeholder="超级管理员"
                disabled={disabled}
                aria-invalid={invalid('nickname')}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor={`${id}-email`}>邮箱</FieldLabel>
                <IconInput
                  id={`${id}-email`}
                  icon={Mail}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={254}
                  placeholder="admin@example.com"
                  disabled={disabled}
                  aria-invalid={invalid('email')}
                />
              </div>
              <div>
                <FieldLabel htmlFor={`${id}-phone`}>手机号</FieldLabel>
                <IconInput
                  id={`${id}-phone`}
                  icon={Phone}
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  autoComplete="tel"
                  maxLength={32}
                  placeholder="选填"
                  disabled={disabled}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {displayError && (
        <div role="alert" className="flex flex-col gap-2 rounded-control bg-rose-soft px-3 py-2.5 text-12 text-rose">
          <p className="flex items-start gap-2">
            <HugeiconsIcon
              icon={TriangleAlert}
              className="mt-px size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            {displayError}
          </p>
          {alreadyInitialized && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => void refreshSession(true)}
            >
              前往登录
            </Button>
          )}
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="mt-1 w-full"
        disabled={disabled}
        aria-busy={disabled}
      >
        {disabled ? (
          <>
            <HugeiconsIcon icon={Loader2} className="animate-spin" strokeWidth={2} aria-hidden="true" />
            正在初始化…
          </>
        ) : (
          <>
            完成初始化并登录
            <HugeiconsIcon icon={ArrowRight} strokeWidth={1.75} aria-hidden="true" />
          </>
        )}
      </Button>
    </form>
  );
}
