import {
  ArchiveIcon as Archive,
  CheckmarkCircle02Icon as CheckCircle,
  DatabaseIcon as Database,
  SparklesIcon as Sparkles,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { getSetupStatusApi } from '@/apis/setup';
import { BrandLockup } from '@/components/display/brand-mark';
import { LoadingText } from '@/components/feedback/loading';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { Button } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { cn } from '@/lib/utils';
import { InitializeForm } from '@/pages/setup/initialize-form';
import { RestoreForm } from '@/pages/setup/restore-form';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

type SetupMode = 'initialize' | 'restore';

const MODE_OPTIONS: {
  id: SetupMode;
  icon: typeof Sparkles;
  title: string;
  description: string;
}[] = [
  {
    id: 'initialize',
    icon: Sparkles,
    title: '全新初始化',
    description: '配置公共访问地址并创建内置管理员账号。',
  },
  {
    id: 'restore',
    icon: Archive,
    title: '从备份恢复',
    description: '上传 .tar.gz 备份包，恢复原有数据与密钥。',
  },
];

function SetupLayout({ engine, children }: { engine?: 'sqlite' | 'postgresql'; children: ReactNode }) {
  return (
    <div lang="zh-CN" className="relative isolate flex min-h-svh flex-col bg-canvas text-fg">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div
          className="absolute inset-0 bg-[length:40px_40px] sm:bg-[length:48px_48px]"
          style={{
            backgroundImage:
              'linear-gradient(color-mix(in oklab, var(--fg-1) 4%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in oklab, var(--fg-1) 4%, transparent) 1px, transparent 1px)',
            maskImage: 'linear-gradient(to bottom, black, black 45%, transparent 90%)',
            WebkitMaskImage: 'linear-gradient(to bottom, black, black 45%, transparent 90%)',
          }}
        />
        <div
          className="absolute -top-36 left-1/2 h-[340px] w-[720px] -translate-x-1/2 rounded-full blur-3xl"
          style={{
            background:
              'radial-gradient(closest-side, color-mix(in oklab, var(--accent) 13%, transparent), transparent)',
          }}
        />
      </div>

      <main className="mx-auto flex w-full max-w-[640px] flex-1 flex-col justify-center gap-6 px-5 py-10 sm:px-8 sm:py-14">
        <div className="flex items-center justify-between gap-3">
          <BrandLockup size={22} />
          <div className="flex items-center gap-2">
            {engine && (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-pill bg-raised px-2.5 font-mono text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
                <HugeiconsIcon icon={Database} className="size-3 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
                {engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}
              </span>
            )}
            <ThemeToggle
              variant="circle"
              className="size-8 pressable rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)] active:bg-active [&_svg]:stroke-[1.5]"
              iconClassName="size-4"
            />
          </div>
        </div>

        {children}

        <p className="text-center text-11 text-fg-4">
          此页面仅在系统尚未初始化时开放，完成配置或备份恢复后会自动关闭。
        </p>
      </main>
    </div>
  );
}

export default function SetupPage() {
  const [mode, setMode] = useState<SetupMode>('initialize');
  const [locked, setLocked] = useState(false);
  const refreshSession = useAuthStore((state) => state.refreshSession);
  const status = useQuery({
    queryKey: queryKeys.setupStatus,
    queryFn: ({ signal }) => getSetupStatusApi(signal),
    staleTime: 0,
    retry: false,
  });

  useDocumentTitle('初始化');

  if (status.data?.initialized) {
    return (
      <SetupLayout engine={status.data.database_type}>
        <section className="mx-auto flex w-full max-w-[440px] rise-in flex-col items-center gap-4 rounded-card bg-raised p-7 text-center shadow-[var(--elev-panel)]">
          <span className="flex size-11 items-center justify-center rounded-full bg-teal-soft text-teal">
            <HugeiconsIcon icon={CheckCircle} className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="space-y-1.5">
            <h1 className="text-18 font-medium text-fg">系统已完成初始化</h1>
            <p className="text-13 leading-relaxed text-fg-3">当前实例已经存在内置管理员账号，请直接登录控制台。</p>
          </div>
          <Button variant="primary" size="lg" className="mt-1 w-full" onClick={() => void refreshSession(true)}>
            前往登录
          </Button>
        </section>
      </SetupLayout>
    );
  }

  return (
    <SetupLayout engine={status.data?.database_type}>
      <section aria-labelledby="setup-title" className="flex rise-in flex-col gap-6">
        <div className="space-y-1.5">
          <p className="inline-flex items-center gap-2 mono-label">
            <span aria-hidden="true" className="size-1.5 live-dot rounded-full" />
            FIRST-TIME SETUP
          </p>
          <h1 id="setup-title" className="text-24 font-medium tracking-tight text-fg">
            欢迎使用 Shion
          </h1>
          <p className="text-13 leading-relaxed text-fg-3">
            请选择初始化方式：设置访问地址与管理员账号开始全新部署，或直接上传备份恢复已有实例。
          </p>
        </div>

        <fieldset className="grid gap-3 border-0 p-0 sm:grid-cols-2" aria-label="初始化方式">
          {MODE_OPTIONS.map((option) => {
            const active = mode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                disabled={locked}
                onClick={() => setMode(option.id)}
                className={cn(
                  'group flex cursor-pointer items-start gap-3 rounded-card p-4 text-left transition-all outline-none',
                  'focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-55',
                  active
                    ? 'bg-raised shadow-[inset_0_0_0_1px_var(--accent),0_1px_2px_rgb(0_0_0/0.06)]'
                    : 'bg-surface/80 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-raised hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
                )}
              >
                <span
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-control transition-colors',
                    active
                      ? 'bg-accent-soft text-accent-text'
                      : 'bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] group-hover:text-fg-2',
                  )}
                >
                  <HugeiconsIcon icon={option.icon} className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-13 font-medium text-fg">
                    {option.title}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-2 rounded-full transition-colors',
                        active ? 'bg-[var(--accent)]' : 'bg-transparent shadow-[inset_0_0_0_1px_var(--line-strong)]',
                      )}
                    />
                  </span>
                  <span className="mt-0.5 block text-12 leading-relaxed text-fg-3">{option.description}</span>
                </span>
              </button>
            );
          })}
        </fieldset>

        <div className="rounded-card bg-raised p-5 shadow-[var(--elev-panel)] sm:p-6">
          {status.isPending ? (
            <div className="py-8">
              <LoadingText>正在读取实例状态…</LoadingText>
            </div>
          ) : status.isError || !status.data ? (
            <div role="alert" className="flex flex-col gap-3 rounded-control bg-rose-soft p-4 text-12 text-rose">
              <p className="flex items-start gap-2">
                <HugeiconsIcon
                  icon={TriangleAlert}
                  className="mt-px size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                无法加载初始化状态，请检查主控服务是否正常运行。
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                disabled={status.isFetching}
                onClick={() => void status.refetch()}
              >
                重试
              </Button>
            </div>
          ) : mode === 'initialize' ? (
            <InitializeForm
              key={status.data.default_public_url}
              defaultPublicUrl={status.data.default_public_url}
              onBusyChange={setLocked}
            />
          ) : (
            <RestoreForm
              databaseType={status.data.database_type}
              maxBackupBytes={status.data.max_backup_bytes}
              onBusyChange={setLocked}
            />
          )}
        </div>
      </section>
    </SetupLayout>
  );
}
