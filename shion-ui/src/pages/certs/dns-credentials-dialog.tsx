import {
  CloudIcon as Cloud,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Button, IconButton } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { type Cert, type DnsProvider, formatDate } from '@/services/certs/model';

/** Cloudflare 凭据列表弹窗：每个凭据一行卡片（Token 状态、使用中的证书），可新增、编辑、删除。 */
export function DnsCredentialsDialog({
  open,
  providers,
  certs,
  onClose,
  onAdd,
  onEdit,
  onDelete,
}: {
  open: boolean;
  providers: DnsProvider[];
  certs: Cert[];
  onClose: () => void;
  onAdd: () => void;
  onEdit: (provider: DnsProvider) => void;
  onDelete: (provider: DnsProvider) => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={600}
      title="DNS 凭据"
      description="Let's Encrypt 证书通过这些 DNS API 凭据完成 DNS-01 校验；密钥加密保存，不会回显。"
      bodyClassName="pb-4"
      footer={
        <>
          <span className="mr-auto text-12 text-fg-3">{providers.length} 个凭据</span>
          <Button variant="primary" onClick={onAdd}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
            添加凭据
          </Button>
        </>
      }
    >
      {providers.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-card bg-inset/60 px-6 py-10 text-center shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <span className="flex size-10 items-center justify-center rounded-control bg-accent-soft text-accent-text">
            <HugeiconsIcon icon={Cloud} className="size-5" strokeWidth={1.5} aria-hidden="true" />
          </span>
          <p className="text-14 font-medium text-fg">还没有 DNS 凭据</p>
          <p className="max-w-sm text-12 text-pretty text-fg-3">
            添加 Cloudflare / 阿里云 / 腾讯云 / DNSPod 凭据后，可用 DNS-01 申请 Let's Encrypt 证书。
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {providers.map((provider) => {
            const used = certs.filter((cert) => cert.dns_provider_id === provider.id);
            return (
              <li
                key={provider.id}
                className="flex items-start gap-3 rounded-card bg-raised p-3.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text">
                  <HugeiconsIcon icon={Cloud} className="size-[18px]" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-14 font-medium text-fg">
                    <span className="truncate">{provider.name}</span>
                    <span className="inline-flex h-5 shrink-0 items-center rounded-pill bg-inset px-2 text-11 font-medium text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                      {provider.type}
                    </span>
                    <span
                      className={cn(
                        'inline-flex h-5 shrink-0 items-center rounded-pill px-2 text-11 font-medium',
                        provider.token_configured ? 'bg-teal/15 text-teal' : 'bg-rose/15 text-rose',
                      )}
                    >
                      {provider.token_configured
                        ? provider.token_hint
                          ? `凭据 ···${provider.token_hint}`
                          : '凭据已配置'
                        : '凭据未配置'}
                    </span>
                  </p>
                  <p className="mt-1 text-12 text-fg-3 tnum">添加于 {formatDate(provider.created_at)}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {used.length ? (
                      used.map((cert) => (
                        <span
                          key={cert.id}
                          title={cert.domains.join(', ')}
                          className="max-w-full truncate rounded-pill bg-inset px-1.5 py-0.5 text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
                        >
                          {cert.name}
                        </span>
                      ))
                    ) : (
                      <span className="text-12 text-fg-3">未被证书使用</span>
                    )}
                  </div>
                </div>
                <span className="flex shrink-0 items-center gap-0.5">
                  <IconButton size="xs" label={`编辑 ${provider.name}`} onClick={() => onEdit(provider)}>
                    <HugeiconsIcon aria-hidden="true" icon={Pencil} strokeWidth={1.5} />
                  </IconButton>
                  <IconButton
                    size="xs"
                    label={`删除 ${provider.name}`}
                    title={used.length ? '仍有证书使用此凭据' : '删除'}
                    onClick={() => onDelete(provider)}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
                  </IconButton>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
