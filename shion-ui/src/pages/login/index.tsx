import {
  ArrowRight01Icon as ArrowRight,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  InfoIcon as Info,
  Loading03Icon as Loader2,
  LockIcon as Lock,
  TriangleAlertIcon as TriangleAlert,
  UserRoundIcon as UserRound,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { getLoginOptionsApi } from '@/apis/auth';
import { BrandLockup } from '@/components/display/brand-mark';
import { LoadingText } from '@/components/feedback/loading';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { Button } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { cn } from '@/lib/utils';
import { LoginCover } from '@/pages/login/login-cover';
import { TurnstileChallenge } from '@/pages/login/turnstile-challenge';
import { queryKeys } from '@/services/query-keys';
import { type SignOutReason, useAuthStore } from '@/stores/auth';
import { errorMessage } from '@/utils/errors';

const notices: Record<Exclude<SignOutReason, null>, string> = {
  expired: '登录已过期，请重新登录。',
  'signed-out': '你已退出登录。',
  'password-changed': '密码已修改，请使用新密码登录。',
};

type Field = 'username' | 'password';

export default function LoginPage() {
  const login = useAuthStore((state) => state.login);
  const signOutReason = useAuthStore((state) => state.signOutReason);
  const options = useQuery({
    queryKey: queryKeys.loginOptions,
    queryFn: ({ signal }) => getLoginOptionsApi(signal),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const [turnstileToken, setTurnstileToken] = useState('');
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const needsChallenge = options.data?.turnstile_enabled === true;
  const usernameId = useId();
  const passwordId = useId();
  const errorId = useId();
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState<{ message: string; field?: Field } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useDocumentTitle('登录');
  useEffect(() => {
    usernameRef.current?.focus();
  }, []);

  const trackCapsLock = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!options.data || options.isError) {
      setError({ message: '登录安全配置尚未加载，请重试。' });
      return;
    }
    if (needsChallenge && !turnstileToken) {
      setError({ message: '请先完成人机校验。' });
      return;
    }
    const name = username.trim();
    if (!name) {
      setError({ message: '请输入用户名。', field: 'username' });
      usernameRef.current?.focus();
      return;
    }
    if (!password) {
      setError({ message: '请输入密码。', field: 'password' });
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // The route's guest loader re-runs on the new session and redirects to `?redirect=` or home.
      const token = turnstileToken;
      setTurnstileToken('');
      await login({ username: name, password, turnstile_token: needsChallenge ? token : undefined });
    } catch (err) {
      setError({ message: errorMessage(err, '登录失败，请稍后重试。') });
      setSubmitting(false);
      setChallengeAttempt((value) => value + 1);
      void options.refetch();
      // Keep the username; clear nothing, but make retyping the password quick.
      requestAnimationFrame(() => passwordRef.current?.select());
    }
  }

  const notice = !error && signOutReason ? notices[signOutReason] : null;
  const invalid = (field: Field) => (error && (!error.field || error.field === field) ? true : undefined);

  return (
    <main className="flex min-h-svh bg-canvas">
      <LoginCover className="m-2 mr-0 hidden min-w-0 flex-1 lg:flex" />

      <section
        aria-labelledby="login-title"
        className="flex min-h-svh w-full shrink-0 flex-col px-6 py-6 sm:px-10 lg:w-[440px]"
      >
        <header className="flex h-8 items-center justify-between">
          <BrandLockup size={22} className="lg:invisible" />
          <ThemeToggle
            variant="circle"
            className="size-8 pressable rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)] active:bg-active [&_svg]:stroke-[1.5]"
            iconClassName="size-4"
          />
        </header>

        <div className="mx-auto flex w-full max-w-[340px] flex-1 flex-col justify-center py-12">
          <div className="rise-in">
            <h1 id="login-title" className="text-20 font-medium text-fg">
              欢迎登录
            </h1>
            <p className="mt-1 text-13 text-fg-3">请输入您的账号与密码以继续访问。</p>
          </div>

          {notice && (
            <p
              role="status"
              className="mt-6 flex items-start gap-2 rounded-control bg-inset px-3 py-2 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
            >
              <HugeiconsIcon
                icon={Info}
                className="mt-px size-3.5 shrink-0 text-fg-3"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              {notice}
            </p>
          )}

          <form
            onSubmit={onSubmit}
            noValidate
            className="mt-6 flex flex-col gap-4"
            aria-describedby={error ? errorId : undefined}
          >
            <div>
              <label htmlFor={usernameId} className="mb-1.5 block text-12 font-medium text-fg-2">
                用户名
              </label>
              <IconInput
                ref={usernameRef}
                id={usernameId}
                icon={UserRound}
                fieldSize="lg"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error?.field === 'username') setError(null);
                }}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
                placeholder="输入用户名"
                disabled={submitting}
                aria-invalid={invalid('username')}
              />
            </div>

            <div>
              <label htmlFor={passwordId} className="mb-1.5 block text-12 font-medium text-fg-2">
                密码
              </label>
              <IconInput
                ref={passwordRef}
                id={passwordId}
                icon={Lock}
                fieldSize="lg"
                type={reveal ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error?.field === 'password') setError(null);
                }}
                onKeyDown={trackCapsLock}
                onKeyUp={trackCapsLock}
                onBlur={() => setCapsLock(false)}
                autoComplete="current-password"
                maxLength={256}
                placeholder="输入密码"
                disabled={submitting}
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
                    {reveal ? (
                      <HugeiconsIcon aria-hidden="true" icon={EyeOff} strokeWidth={1.75} />
                    ) : (
                      <HugeiconsIcon aria-hidden="true" icon={Eye} strokeWidth={1.75} />
                    )}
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

            {options.isPending && <LoadingText>正在加载登录安全配置…</LoadingText>}
            {options.isError && (
              <div role="alert" className="text-12 text-rose">
                登录安全配置加载失败。
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={options.isFetching}
                  onClick={() => void options.refetch()}
                >
                  重试
                </Button>
              </div>
            )}
            {needsChallenge && options.data && (
              <TurnstileChallenge
                siteKey={options.data.site_key}
                action={options.data.action}
                attempt={challengeAttempt}
                onToken={setTurnstileToken}
              />
            )}

            {error && (
              <p
                id={errorId}
                role="alert"
                className="flex items-start gap-2 rounded-control bg-rose-soft px-3 py-2 text-12 text-rose"
              >
                <HugeiconsIcon
                  icon={TriangleAlert}
                  className="mt-px size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                {error.message}
              </p>
            )}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="mt-1 w-full"
              disabled={submitting || !options.data || options.isError || (needsChallenge && !turnstileToken)}
              aria-busy={submitting}
            >
              {submitting ? (
                <>
                  <HugeiconsIcon icon={Loader2} className="animate-spin" strokeWidth={2} aria-hidden="true" />
                  正在登录…
                </>
              ) : (
                <>
                  登录
                  <HugeiconsIcon icon={ArrowRight} strokeWidth={1.75} aria-hidden="true" />
                </>
              )}
            </Button>
          </form>

          <p className="mt-6 text-12 text-fg-3">如需协助或重置访问权限，请联系管理员。</p>
        </div>

        <footer className="flex flex-col gap-1 text-11 text-fg-4">
          <p>为保障账号安全，短时间内多次验证失败将暂时限制登录。</p>
        </footer>
      </section>
    </main>
  );
}
