import {
  Download01Icon as Download,
  EllipsisIcon as Ellipsis,
  FileSecurityIcon as FileSecurity,
  KeyRoundIcon as KeyRound,
  PencilIcon as Pencil,
  RefreshCwIcon as RefreshCw,
  ServerIcon as Server,
  TrashIcon as Trash2,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Button, IconButton } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { Cert } from '@/services/certs/model';
import { downloadCertificate } from '@/services/certs/queries';

export type CertActions = {
  onIssue: (cert: Cert) => void;
  onEdit: (cert: Cert) => void;
  onReplace: (cert: Cert) => void;
  onDeployments: (cert: Cert) => void;
  onDeploy: (cert: Cert) => void;
  onDelete: (cert: Cert) => void;
  onAutoRenew: (cert: Cert, value: boolean) => void;
};

/** 行操作：主按钮随证书来源变化（ACME 签发 / 续期，手动证书替换文件）。 */
export function CertRowActions({ cert, actions }: { cert: Cert; actions: CertActions }) {
  const busy = cert.operation !== null;
  const primary =
    cert.source !== 'manual'
      ? {
          label: cert.issued_at && !cert.needs_reissue ? '续期' : '签发',
          icon: RefreshCw,
          run: () => actions.onIssue(cert),
        }
      : { label: '替换', icon: Upload, run: () => actions.onReplace(cert) };
  return (
    <span className="flex items-center justify-end gap-0.5">
      <Button variant="outline" size="xs" disabled={busy} onClick={primary.run}>
        <HugeiconsIcon
          aria-hidden="true"
          icon={primary.icon}
          className={cn(busy && cert.operation !== 'deploy' && 'animate-spin motion-reduce:animate-none')}
        />
        {busy && cert.operation !== 'deploy' ? '进行中' : primary.label}
      </Button>
      <MenuRoot>
        <MenuTrigger render={<IconButton size="xs" label={`${cert.name} 操作`} />}>
          <HugeiconsIcon aria-hidden="true" icon={Ellipsis} strokeWidth={1.5} />
        </MenuTrigger>
        <MenuContent align="end" className="min-w-40">
          <MenuGroup>
            {cert.source !== 'manual' && (
              <MenuItem onClick={() => actions.onEdit(cert)}>
                <HugeiconsIcon aria-hidden="true" icon={Pencil} />
                编辑配置
              </MenuItem>
            )}
            <MenuItem onClick={() => actions.onDeployments(cert)}>
              <HugeiconsIcon aria-hidden="true" icon={Server} />
              管理部署目标
            </MenuItem>
            <MenuItem
              disabled={busy || !cert.deployments.length || !cert.expires_at}
              onClick={() => actions.onDeploy(cert)}
            >
              <HugeiconsIcon aria-hidden="true" icon={RefreshCw} />
              部署到全部目标
            </MenuItem>
            {cert.source === 'manual' && (
              <MenuItem onClick={() => actions.onReplace(cert)}>
                <HugeiconsIcon aria-hidden="true" icon={Upload} />
                替换证书文件
              </MenuItem>
            )}
          </MenuGroup>
          <MenuSeparator />
          <MenuGroup>
            <MenuItem disabled={!cert.issued_at} onClick={() => void downloadCertificate(cert.id, 'bundle')}>
              <HugeiconsIcon aria-hidden="true" icon={Download} />
              下载证书与私钥
            </MenuItem>
            <MenuItem disabled={!cert.issued_at} onClick={() => void downloadCertificate(cert.id, 'fullchain')}>
              <HugeiconsIcon aria-hidden="true" icon={FileSecurity} />
              下载证书链
            </MenuItem>
            <MenuItem disabled={!cert.issued_at} onClick={() => void downloadCertificate(cert.id, 'private-key')}>
              <HugeiconsIcon aria-hidden="true" icon={KeyRound} />
              下载私钥
            </MenuItem>
          </MenuGroup>
          <MenuSeparator />
          <MenuItem variant="destructive" disabled={busy} onClick={() => actions.onDelete(cert)}>
            <HugeiconsIcon aria-hidden="true" icon={Trash2} />
            删除证书
          </MenuItem>
        </MenuContent>
      </MenuRoot>
    </span>
  );
}
