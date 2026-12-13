import {
  AlertCircleIcon as AlertCircle,
  KeyRoundIcon as KeyRound,
  ShieldCheckIcon as ShieldCheck,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Switch } from '@/components/ui/switch';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { type CertActions, CertRowActions } from '@/pages/certs/cert-actions';
import {
  type Cert,
  daysLeft,
  deploySummary,
  formatDate,
  healthMeta,
  healthOf,
  leftTint,
  lifetimeRatio,
  renewAt,
} from '@/services/certs/model';

export const sourceMeta = {
  acme: { label: "Let's Encrypt", icon: ShieldCheck },
  self_signed: { label: '本地自签名', icon: KeyRound },
  manual: { label: '手动上传', icon: Upload },
} as const;

const MAX_DOTS = 8;

/** 剩余天数印章：外圈为剩余有效期进度环，内圈虚线，中心为剩余天数。 */
function Seal({ cert }: { cert: Cert }) {
  const left = daysLeft(cert);
  const tint = leftTint(left);
  const used = lifetimeRatio(cert);
  const size = 64;
  const r = 27;
  const c = 2 * Math.PI * r;
  const value = used === null ? 0 : Math.max(0, Math.min(1, 1 - used));
  return (
    <span
      role="img"
      aria-label={left === null ? '尚未签发' : left < 0 ? `已过期 ${-left} 天` : `剩余 ${left} 天`}
      title={left === null ? '尚未签发' : left < 0 ? `已过期 ${-left} 天` : `剩余 ${left} 天`}
      className={cn('relative flex shrink-0 items-center justify-center', tint ? tintClasses[tint].text : 'text-fg-4')}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        className="absolute inset-0 -rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="currentColor"
          fillOpacity={0.07}
          stroke="var(--data-track)"
          strokeWidth={3}
        />
        {value > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={3}
            strokeLinecap="round"
            strokeDasharray={`${c * value} ${c}`}
            className="transition-[stroke-dasharray] duration-700 motion-reduce:transition-none"
          />
        )}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={21}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.45}
          strokeWidth={0.8}
          strokeDasharray="2 2.5"
        />
      </svg>
      <span aria-hidden="true" className="relative flex flex-col items-center leading-none tnum">
        {left === null ? (
          <span className="text-11 font-medium">待签发</span>
        ) : left < 0 ? (
          <>
            <span className="text-11 font-medium">已过期</span>
            <span className="mt-1 text-10 opacity-80">{-left} 天</span>
          </>
        ) : (
          <>
            <span className="font-serif text-[20px] font-semibold">{left}</span>
            <span className="mt-0.5 text-10 opacity-80">天</span>
          </>
        )}
      </span>
    </span>
  );
}

/** 签名线：上方为值，下方为细线与小字标签。 */
function SignLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate pb-1 font-serif text-13 text-fg tnum">{value}</p>
      <p className="border-t border-line pt-1 text-10 tracking-wider text-fg-3">{label}</p>
    </div>
  );
}

/** 部署目标状态点：成功青绿、失败玫红、进行中琥珀闪烁、未部署空心。 */
function DeployDots({ cert }: { cert: Cert }) {
  const summary = deploySummary(cert);
  if (!summary.total) return <span className="text-12 text-fg-3">未配置部署</span>;
  return (
    <span className="flex min-w-0 items-center gap-2 text-12 text-fg-3">
      <span className="flex items-center gap-1" aria-hidden="true">
        {cert.deployments.slice(0, MAX_DOTS).map((item) => (
          <span
            key={item.id}
            className={cn(
              'size-2 rounded-full',
              item.last_status === 'success'
                ? 'bg-teal'
                : item.last_status === 'error'
                  ? 'bg-rose'
                  : item.last_status === 'pending'
                    ? 'animate-pulse bg-amber motion-reduce:animate-none'
                    : 'shadow-[inset_0_0_0_1.5px_var(--fg-4)]',
            )}
          />
        ))}
        {summary.total > MAX_DOTS && <span className="text-11">+{summary.total - MAX_DOTS}</span>}
      </span>
      <span className="truncate tnum">
        部署 {summary.ok}/{summary.total}
        {summary.failed > 0 && <span className="text-rose"> · {summary.failed} 失败</span>}
      </span>
    </span>
  );
}

/**
 * 证书样式卡片：外框 + 内框双线与四角装饰，卡片右上角悬挂状态书签（绶带）；
 * 正文为「颁发给」域名（右侧为剩余天数印章）与签发 / 到期 / 颁发机构签名线，底部为部署状态、自动续期与操作。
 * 整张卡片点击打开详情，内部开关与按钮位于点击层之上。
 */
export function CertCard({
  cert,
  index,
  selected,
  actions,
  onOpen,
}: {
  cert: Cert;
  index: number;
  selected: boolean;
  actions: CertActions;
  onOpen: () => void;
}) {
  const health = healthOf(cert);
  const meta = healthMeta[health];
  const source = sourceMeta[cert.source];
  const names = [...cert.domains, ...(cert.ip_addresses ?? [])];
  const primary = names[0] ?? cert.name;
  const renew = renewAt(cert);
  const accent = meta.tint ? tintClasses[meta.tint] : null;
  const corner = 'pointer-events-none absolute size-3 border-fg-4';

  return (
    <article
      aria-labelledby={`cert-${cert.id}`}
      style={{ animationDelay: `${Math.min(index, 12) * 35}ms` }}
      className={cn(
        'group/card relative isolate flex rise-in flex-col rounded-[14px] bg-raised p-[6px] shadow-[inset_0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.04)] transition-[box-shadow,translate] duration-200 hover:-translate-y-px hover:shadow-[inset_0_0_0_1px_var(--line-strong),0_14px_34px_-18px_rgb(0_0_0/0.4)] motion-reduce:transition-none motion-reduce:hover:translate-y-0',
        selected &&
          'shadow-[inset_0_0_0_1.5px_color-mix(in_oklab,var(--accent)_70%,transparent)] hover:shadow-[inset_0_0_0_1.5px_color-mix(in_oklab,var(--accent)_70%,transparent),0_14px_34px_-18px_rgb(0_0_0/0.4)]',
      )}
    >
      {/* 状态书签：整行右对齐，距卡片右边 36px */}
      <span className="pointer-events-none absolute inset-x-0 top-0 z-[2] flex justify-end pr-9">
        <span
          className={cn(
            'flex w-6 justify-center pt-2 pb-3.5 text-10 leading-3 font-semibold tracking-[0.2em] text-fg-on-strong [writing-mode:vertical-rl]',
            accent ? accent.fill : 'bg-fg-4',
            meta.pulse && 'animate-pulse motion-reduce:animate-none',
          )}
          style={{ clipPath: 'polygon(0 0, 100% 0, 100% 100%, 50% 84%, 0 100%)' }}
        >
          {meta.label}
        </span>
      </span>

      <div className="relative flex flex-1 flex-col overflow-hidden rounded-[9px] border border-line bg-surface">
        {/* 内框与四角装饰 */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-[4px] rounded-[6px] border border-line-subtle"
        />
        <span aria-hidden="true" className={cn(corner, 'top-2 left-2 border-t border-l')} />
        <span aria-hidden="true" className={cn(corner, 'top-2 right-2 border-t border-r')} />
        <span aria-hidden="true" className={cn(corner, 'bottom-2 left-2 border-b border-l')} />
        <span aria-hidden="true" className={cn(corner, 'right-2 bottom-2 border-r border-b')} />

        <div className="relative flex flex-1 flex-col gap-4 pt-8 pr-6 pb-4 pl-5">
          <div className="pr-10">
            <p className="flex items-center gap-1.5 font-serif text-10 tracking-[0.32em] text-fg-3 uppercase">
              <HugeiconsIcon icon={source.icon} className="size-3" strokeWidth={1.75} aria-hidden="true" />
              TLS Certificate
            </p>
            <div className="mt-3 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-11 text-fg-3">颁发给</p>
                <h3
                  id={`cert-${cert.id}`}
                  className="mt-0.5 font-serif text-[20px] leading-7 font-semibold tracking-tight text-fg"
                >
                  <button
                    type="button"
                    onClick={onOpen}
                    title={`查看 ${cert.name} 详情`}
                    className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-[9px] focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
                  >
                    {primary}
                  </button>
                </h3>
                <p className="mt-0.5 truncate text-12 text-fg-3">
                  {cert.name !== primary ? `${cert.name} · ` : ''}
                  {source.label}
                  {cert.version_staging && ' · 测试环境'}
                </p>
                {names.length > 1 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {names.slice(1, 3).map((name) => (
                      <span
                        key={name}
                        className="max-w-full truncate rounded-[5px] px-1.5 py-px font-mono text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"
                      >
                        {name}
                      </span>
                    ))}
                    {names.length > 3 && (
                      <span className="px-1 text-11 text-fg-3" title={names.slice(3).join('\n')}>
                        +{names.length - 3}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <Seal cert={cert} />
            </div>
          </div>

          <div className="mt-auto grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
            <SignLine label="签发日期" value={formatDate(cert.issued_at)} />
            <SignLine label="到期日期" value={formatDate(cert.expires_at)} />
            <div className="col-span-2 min-w-0">
              <SignLine
                label="颁发机构"
                value={cert.issuer ?? (cert.source === 'self_signed' ? '主控本地签发' : '—')}
              />
            </div>
          </div>

          <p className="flex items-center justify-between gap-3 font-mono text-10 text-fg-4">
            <span className="truncate">No. {cert.id.slice(-10).toUpperCase()}</span>
            <span className="shrink-0 font-sans text-11 text-fg-3">
              {renew
                ? `${formatDate(renew)} 自动续期`
                : cert.source === 'manual'
                  ? '到期前需替换文件'
                  : cert.auto_renew
                    ? '签发后自动续期'
                    : '未开启自动续期'}
            </span>
          </p>

          {cert.error && health === 'error' && (
            <p className="flex items-start gap-1.5 text-12 text-rose">
              <HugeiconsIcon
                icon={AlertCircle}
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="line-clamp-2">{cert.error}</span>
            </p>
          )}
        </div>

        <footer className="relative flex items-center gap-3 border-t border-dashed border-line py-2.5 pr-6 pl-5">
          <span className="min-w-0 flex-1">
            <DeployDots cert={cert} />
          </span>
          {cert.source !== 'manual' && (
            <span className="relative z-10 flex shrink-0 items-center gap-1.5 text-12 text-fg-3">
              <Switch
                checked={cert.auto_renew}
                onChange={(value) => actions.onAutoRenew(cert, value)}
                aria-label={`${cert.name} 自动续期`}
              />
              <span aria-hidden="true" className="max-sm:hidden">
                自动续期
              </span>
            </span>
          )}
          <span className="relative z-10 shrink-0">
            <CertRowActions cert={cert} actions={actions} />
          </span>
        </footer>
      </div>
    </article>
  );
}
