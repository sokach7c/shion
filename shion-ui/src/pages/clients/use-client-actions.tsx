import { useEffect, useRef, useState } from 'react';
import { getClientInstallationApi, getClientUninstallationApi } from '@/apis/clients';
import { resetClientTrafficApi } from '@/apis/monitoring';
import { toast } from '@/components/ui/toast';
import { queryClient } from '@/lib/query-client';
import {
  InstallationCommandDialog,
  type InstallationCommandState,
} from '@/pages/clients/agent/installation-command-dialog';
import { ServerLogs } from '@/pages/clients/agent/server-logs';
import { ClientConfigDialog } from '@/pages/clients/client-config-dialog';
import { type Client, type ClientConfig, groupsOf } from '@/services/clients/model';
import { clientActions, useLiveClients } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { copyText } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';

type Editing = { mode: 'create' } | { mode: 'edit'; id: string } | null;

/** 客户端操作：配置弹窗（新建 / 编辑）、启停接入、维护、立即上报与删除，列表与详情页共用。 */
export function useClientActions({
  onCreated,
  onRemoved,
}: {
  onCreated?: (id: string) => void;
  onRemoved?: (id: string) => void;
} = {}) {
  const servers = useLiveClients(false);
  const [installation, setInstallation] = useState<InstallationCommandState | null>(null);
  const installationRequest = useRef<AbortController | null>(null);
  useEffect(() => () => installationRequest.current?.abort(), []);
  function closeInstallation() {
    installationRequest.current?.abort();
    installationRequest.current = null;
    setInstallation(null);
  }
  const [editing, setEditing] = useState<Editing>(null);
  const target = editing?.mode === 'edit' ? servers.find((server) => server.id === editing.id) : undefined;

  async function submit(config: ClientConfig) {
    const id = await clientActions.save(target?.id ?? null, config);
    setEditing(null);
    if (target) {
      toast.success('配置已保存', { description: '客户端资产与接入配置已保存。' });
      return;
    }

    toast.success(`已登记 ${config.name}`, {
      description: '在客户端上运行安装命令，探针首次上报后自动补全系统信息。',
      action: { label: '复制安装命令', onClick: () => void install({ id, name: config.name }) },
      duration: 10_000,
    });
    onCreated?.(id);
  }

  async function remove(server: Client) {
    const ok = await confirmDialog({
      title: `删除 ${server.name}？`,
      description: '将移除客户端记录、配置与监控历史。远端探针不会自动卸载，如需卸载请在客户端上手动执行卸载脚本。',
      confirmText: '删除客户端',
      variant: 'destructive',
    });
    if (!ok) return;
    await clientActions.remove(server.id);
    toast.success(`已删除 ${server.name}`);
    onRemoved?.(server.id);
  }

  async function toggleEnabled(server: Client) {
    if (server.enabled) {
      const ok = await confirmDialog({
        title: `停用 ${server.name} 的接入？`,
        description: '停用后探针将被拒绝接入，不再接收监控上报；远端服务不受影响，可随时重新启用。',
        confirmText: '停用接入',
        variant: 'warning',
      });
      if (!ok) return;
    }
    await clientActions.setEnabled(server.id, !server.enabled);
    toast.success(server.enabled ? '已停用接入' : '已启用接入');
  }

  async function toggleMaintenance(server: Client) {
    const on = server.status !== 'maintenance';
    await clientActions.setMaintenance(server.id, on);
    toast.success(on ? '已标记为维护' : '已结束维护');
  }

  async function report(server: Client) {
    await clientActions.report(server.id);
    toast.success('机器信息已刷新', { description: server.name });
  }

  async function install(server: Pick<Client, 'id' | 'name'>) {
    installationRequest.current?.abort();
    const request = new AbortController();
    installationRequest.current = request;
    const selected = { id: server.id, name: server.name };
    setInstallation({ ...selected, status: 'loading', command: '', error: '' });
    try {
      const result = await getClientInstallationApi(server.id, request.signal);
      if (request.signal.aborted || installationRequest.current !== request) return;
      if (!result.command.trim()) throw new Error('未生成安装命令，请重试');
      setInstallation({ ...selected, status: 'ready', command: result.command, error: '' });
    } catch (error) {
      if (request.signal.aborted || installationRequest.current !== request) return;
      setInstallation({
        ...selected,
        status: 'error',
        command: '',
        error: errorMessage(error, '生成安装命令失败'),
      });
    }
  }
  async function uninstall(server: Client) {
    const result = await getClientUninstallationApi(server.id);
    await copyText(result.command, '卸载命令');
  }
  const [logsTarget, setLogsTarget] = useState<{ id: string; name: string } | null>(null);
  const busy = useRef(false);
  function guarded<A extends unknown[]>(action: (...args: A) => Promise<unknown>) {
    return async (...args: A) => {
      if (busy.current) return;
      busy.current = true;
      try {
        await action(...args);
      } catch (error) {
        toast.error(errorMessage(error, '操作失败'));
      } finally {
        busy.current = false;
      }
    };
  }
  const dialog = (
    <>
      {logsTarget && (
        <ServerLogs key={logsTarget.id} id={logsTarget.id} name={logsTarget.name} onClose={() => setLogsTarget(null)} />
      )}
      <InstallationCommandDialog
        state={installation}
        onClose={closeInstallation}
        onRetry={() => {
          if (installation) void install(installation);
        }}
      />
      <ClientConfigDialog
        open={editing !== null && (editing.mode === 'create' || Boolean(target))}
        onOpenChange={(open) => !open && setEditing(null)}
        server={target}
        groups={groupsOf(servers)}
        onSubmit={guarded(submit)}
      />
    </>
  );

  return {
    dialog,
    logs: (server: Client) => setLogsTarget({ id: server.id, name: server.name }),
    resetDisplay: guarded(async (client: Client) => {
      if (
        !(await confirmDialog({
          title: '重置网卡展示累计？',
          description: '更新展示基线，本月已观测流量保持不变。',
          confirmText: '重置展示累计',
        }))
      )
        return;
      await resetClientTrafficApi(client.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.clientTraffic(client.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.trafficAll }),
      ]);
      toast.success('展示累计已重置');
    }),
    create: () => setEditing({ mode: 'create' }),
    edit: (server: Client) => setEditing({ mode: 'edit', id: server.id }),
    remove: guarded(remove),
    toggleEnabled: guarded(toggleEnabled),
    toggleMaintenance: guarded(toggleMaintenance),
    report: guarded(report),
    install,
    uninstall: guarded(uninstall),
  };
}

export type ClientActions = ReturnType<typeof useClientActions>;
