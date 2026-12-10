import {
  ArrowRight01Icon as ArrowRight,
  CheckmarkCircle02Icon as CheckCircle,
  LinkSquare02Icon as ExternalLink,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  GlobeIcon as Globe,
  Loading03Icon as Loader2,
  LockIcon as Lock,
  Mail01Icon as Mail,
  PhoneIcon as Phone,
  TriangleAlertIcon as TriangleAlert,
  UserRoundIcon as UserRound,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useId, useState } from 'react';
import type { AuthSession } from '@/apis/auth';
import { initializeSetupApi } from '@/apis/setup';
import { Notice } from '@/components/feedback/notice';
import { Button, buttonClass } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth';
import { consoleBase } from '@/utils/base-path';
import { errorMessage } from '@/utils/errors';

const USERNAME_RE = /^[A-Za-z0-9_-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function browserOrigin(): string {
  if (typeof window === 'undefined') return '';
  return /^https?:\/\//i.test(window.location.origin) ? window.location.origin : '';
}

function validateOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value) return '请填写公共访问地址。';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '公共地址必须以 http:// 或 https:// 开头。';
    }
    if (parsed.username || parsed.password) return '公共地址不能包含认证信息。';
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash || value.includes('\\')) {
      return '公共地址只能包含协议、域名和端口，不能包含路径或参数。';
    }
    return null;
  } catch {
    return '公共地址格式无效，例如 https://panel.example.com 或 http://192.168.1.10:29880。';
  }
}

function needsHostSwitch(targetOrigin: string): boolean {
  if (typeof window === 'undefined') return false;
  if (LOOPBACK_HOSTS.has(window.location.hostname.toLowerCase())) return false;
  try {
    return new URL(targetOrigin).host.toLowerCase() !== window.location.host.toLowerCase();
  } catch {
    return false;
  }
}

export function InitializeForm({
  defaultPublicUrl,
  onBusyChange,
}: {
  defaultPublicUrl: string;
  onBusyChange: (busy: boolean) => void;
}) {
  const id = useId();
  const acceptSession = useAuthStore((state) => state.acceptSession);
  const currentOrigin = browserOrigin();

  const [publicUrl, setPublicUrl] = useState(currentOrigin || defaultPublicUrl);
  const [username, setUsername] = useState('admin');
  const [nickname, setNickname] = useState('超级管理员');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState(false);
  const [completed, setCompleted] = useState<{ session: AuthSession; publicUrl: string } | null>(null);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      initializeSetupApi({
        public_url: publicUrl.trim().replace(/\/+$/, ''),
        username: username.trim(),
        nickname: nickname.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
      }),
    onMutate: () => onBusyChange(true),
    onSuccess: (session) => {
      const normalized = publicUrl.trim().replace(/\/+$/, '');
      if (needsHostSwitch(normalized)) {
        setCompleted({ session, publicUrl: normalized });
        return;
      }
      acceptSession(session);
    },
    onError: () => onBusyChange(false),
  });

  const urlError = validateOrigin(publicUrl);
  const trimmedUsername = username.trim();
  const usernameError = !trimmedUsername
    ? '请输入管理员用户名。'
    : trimmedUsername.length < 3 || trimmedUsername.length > 64 || !USERNAME_RE.test(trimmedUsername)
      ? '用户名须为 3–64 位字母、数字、下划线或短横线。'
      : null;
  const nicknameError = nickname.trim().length > 32 ? '昵称不能超过 32 个字符。' : null;
  const emailError = email.trim() && !EMAIL_RE.test(email.trim()) ? '邮箱格式无效。' : null;
  const passwordError =
    password.length < 8
      ? '密码至少 8 个字符。'
      : !password.trim()
        ? '密码不能全部为空白字符。'
        : confirmPassword !== password
          ? '两次输入的密码不一致。'
          : null;
  const validationError = urlError ?? usernameError ?? nicknameError ?? emailError ?? passwordError;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (validationError || mutation.isPending) return;
    mutation.mutate();
  }

  if (completed) {
    return (
      <div className="flex flex-col gap-4 rounded-card bg-inset/70 p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="flex items-start gap-2.5">
          <HugeiconsIcon
            icon={CheckCircle}
            className="mt-0.5 size-5 shrink-0 text-teal"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="text-15 font-medium text-fg">初始化已完成</h2>
            <p className="mt-1 text-12 leading-relaxed text-fg-3">
              已创建内置管理员 <span className="font-mono text-fg-2">{completed.session.user.username}</span>
              ，并将公共访问地址设为 <span className="font-mono break-all text-fg-2">{completed.publicUrl}</span>。
            </p>
          </div>
        </div>
        <Notice tone="info" title="已切换到新的公共域名">
          控制台访问地址与当前浏览器域名不同，请打开新地址登录控制台。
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

  const displayError =
    (touched && validationError) || (mutation.error ? errorMessage(mutation.error, '初始化失败') : null);
  const disabled = mutation.isPending;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${id}-url`} className="flex items-center gap-2 text-13 font-medium text-fg">
            <span className="font-mono text-11 text-fg-3">01</span>
            公共访问地址
          </label>
          {currentOrigin && publicUrl.trim().replace(/\/+$/, '') !== currentOrigin && (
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
          placeholder="http://192.168.1.10:29880"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          disabled={disabled}
          aria-invalid={(touched && Boolean(urlError)) || undefined}
        />
        <p className="text-12 leading-relaxed text-fg-3">
          用于生成 Agent 安装命令与订阅链接，可在「系统设置 → 公共地址与 HTTPS」随时修改。
        </p>
      </div>

      <div className="space-y-3.5 border-t border-line-subtle pt-5">
        <p className="flex items-center gap-2 text-13 font-medium text-fg">
          <span className="font-mono text-11 text-fg-3">02</span>
          内置管理员账号
        </p>
        <div className="flex flex-col gap-3.5">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-username`} className="mb-1.5 block text-12 text-fg-3">
                用户名
              </label>
              <IconInput
                id={`${id}-username`}
                icon={UserRound}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
                placeholder="admin"
                disabled={disabled}
                aria-invalid={(touched && Boolean(usernameError)) || undefined}
              />
            </div>
            <div>
              <label htmlFor={`${id}-nickname`} className="mb-1.5 block text-12 text-fg-3">
                昵称（选填）
              </label>
              <IconInput
                id={`${id}-nickname`}
                icon={UserRound}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                maxLength={32}
                placeholder="超级管理员"
                disabled={disabled}
                aria-invalid={(touched && Boolean(nicknameError)) || undefined}
              />
            </div>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-email`} className="mb-1.5 block text-12 text-fg-3">
                邮箱（选填）
              </label>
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
                aria-invalid={(touched && Boolean(emailError)) || undefined}
              />
            </div>
            <div>
              <label htmlFor={`${id}-phone`} className="mb-1.5 block text-12 text-fg-3">
                手机号（选填）
              </label>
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

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-password`} className="mb-1.5 block text-12 text-fg-3">
                密码（至少 8 位）
              </label>
              <IconInput
                id={`${id}-password`}
                icon={Lock}
                type={reveal ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                maxLength={256}
                placeholder="输入管理员密码"
                disabled={disabled}
                aria-invalid={(touched && password.length < 8) || undefined}
                trailing={
                  <button
                    type="button"
                    aria-label={reveal ? '隐藏密码' : '显示密码'}
                    aria-pressed={reveal}
                    onClick={() => setReveal((v) => !v)}
                    className="inline-flex size-7 pressable items-center justify-center rounded-pill text-fg-3 outline-none hover:bg-hover hover:text-fg [&_svg]:size-3.5"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} strokeWidth={1.75} />
                  </button>
                }
              />
            </div>

            <div>
              <label htmlFor={`${id}-confirm`} className="mb-1.5 block text-12 text-fg-3">
                确认密码
              </label>
              <IconInput
                id={`${id}-confirm`}
                icon={Lock}
                type={reveal ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                maxLength={256}
                placeholder="再次输入密码"
                disabled={disabled}
                aria-invalid={(touched && confirmPassword !== password) || undefined}
              />
            </div>
          </div>
        </div>
      </div>

      {displayError && (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-rose-soft px-3.5 py-2.5 text-12 text-rose">
          <HugeiconsIcon
            icon={TriangleAlert}
            className="mt-px size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {displayError}
        </p>
      )}

      <div className="flex flex-col-reverse gap-3 border-t border-line-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-12 text-fg-3">创建后将自动登录该内置管理员账号。</p>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full sm:w-auto sm:min-w-[168px]"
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
      </div>
    </form>
  );
}
