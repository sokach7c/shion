import {
  ArchiveIcon as Archive,
  CheckmarkCircle02Icon as CheckCircle,
  DatabaseIcon as Database,
  SparklesIcon as Sparkles,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getSetupStatusApi } from '@/apis/setup';
import { BrandLockup } from '@/components/display/brand-mark';
import { LoadingText } from '@/components/feedback/loading';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { cn } from '@/lib/utils';
import { LoginCover, RevealText, RotatingKeyword } from '@/pages/login/login-cover';
import { InitializeForm } from '@/pages/setup/initialize-form';
import { RestoreForm } from '@/pages/setup/restore-form';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

type SetupMode = 'initialize' | 'restore';

const MODES: readonly SetupMode[] = ['initialize', 'restore'];

const MODE_LABELS: Record<SetupMode, { icon: typeof Sparkles; label: string }> = {
  initialize: { icon: Sparkles, label: '全新初始化' },
  restore: { icon: Archive, label: '从备份恢复' },
};

function EngineBadge({ engine, className }: { engine: 'sqlite' | 'postgresql'; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-pill bg-raised/90 px-2.5 font-mono text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
        className,
      )}
    >
      <HugeiconsIcon icon={Database} className="size-3 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
      {engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}
    </span>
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
    refetchOnWindowFocus: false,
    retry: false,
  });

  useDocumentTitle('初始化');

  const engine = status.data?.database_type;

  return (
    <main lang="zh-CN" className="flex min-h-svh bg-canvas text-fg">
      <LoginCover
        className="m-2 mr-0 hidden min-w-0 flex-1 lg:flex"
        headerExtra={engine ? <EngineBadge engine={engine} /> : undefined}
        headline={
          <>
            <span className="flex flex-wrap items-baseline">
              <RevealText text="从这里部署" />
              <RotatingKeyword />
              <RevealText text="，" delay={0.1} />
            </span>
            <RevealText text="几步即可上线。" delay={0.25} className="block text-fg-3" />
          </>
        }
        description="设置访问地址与管理员账号开始全新部署，或上传备份包直接恢复原有数据与密钥。"
      />

      <section
        aria-labelledby="setup-title"
        className="flex min-h-svh w-full shrink-0 flex-col px-6 py-6 sm:px-10 lg:w-[460px] xl:w-[480px]"
      >
        <header className="flex h-8 items-center justify-between gap-2">
          <BrandLockup size={22} className="lg:invisible" />
          <div className="flex items-center gap-2">
            {engine && <EngineBadge engine={engine} className="lg:hidden" />}
            <ThemeToggle
              variant="circle"
              className="size-8 pressable rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)] active:bg-active [&_svg]:stroke-[1.5]"
              iconClassName="size-4"
            />
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center py-8 sm:py-10">
          {status.data?.initialized ? (
            <div className="flex rise-in flex-col gap-5 rounded-card bg-raised p-6 shadow-[var(--elev-panel)]">
              <span className="flex size-10 items-center justify-center rounded-full bg-teal-soft text-teal">
                <HugeiconsIcon icon={CheckCircle} className="size-5" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h1 id="setup-title" className="text-18 font-medium text-fg">
                  系统已完成初始化
                </h1>
                <p className="text-13 leading-relaxed text-fg-3">
                  当前实例已创建内置管理员账号，请前往登录页面进入控制台。
                </p>
              </div>
              <Button variant="primary" size="lg" className="w-full" onClick={() => void refreshSession(true)}>
                前往登录
              </Button>
            </div>
          ) : (
            <>
              <div className="rise-in">
                <h1 id="setup-title" className="text-20 font-medium text-fg">
                  初始化实例
                </h1>
                <p className="mt-1 text-13 text-fg-3">
                  {mode === 'initialize'
                    ? '设置公共访问地址与内置管理员账号即可开始使用。'
                    : '从 .shionbak 加密归档恢复数据与密钥。'}
                </p>
              </div>

              <div className="mt-5">
                <Segmented
                  options={MODES}
                  value={mode}
                  onChange={setMode}
                  disabled={locked}
                  label="初始化方式"
                  className="[&_button]:h-8"
                  renderOption={(option) => {
                    const meta = MODE_LABELS[option];
                    return (
                      <>
                        <HugeiconsIcon icon={meta.icon} strokeWidth={1.75} aria-hidden="true" />
                        {meta.label}
                      </>
                    );
                  }}
                />
              </div>

              <div className="mt-6">
                {status.isPending ? (
                  <div className="py-10">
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
                  <div key="initialize" className="rise-in">
                    <InitializeForm defaultPublicUrl={status.data.default_public_url} onBusyChange={setLocked} />
                  </div>
                ) : (
                  <div key="restore" className="rise-in">
                    <RestoreForm
                      databaseType={status.data.database_type}
                      maxBackupBytes={status.data.max_backup_bytes}
                      onBusyChange={setLocked}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <footer className="flex flex-col gap-1 text-11 text-fg-4">
          <p>此页面仅在系统尚未初始化时开放，完成配置或备份恢复后会自动关闭。</p>
        </footer>
      </section>
    </main>
  );
}
