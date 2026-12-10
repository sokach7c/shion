import type { SavedSource } from '@/apis/clash';
import { StatusDot } from '@/components/display/cells';
import { SelectMenu } from '@/components/form/controls';
import { ChoiceChip, ChoiceGroup } from '@/components/form/option-fields';
import { useClientList } from '@/services/clients/queries';

/** 与主控 `agent_fetch.AGENT_USER_AGENT` 一致；经节点拉取固定使用此 UA。 */
const AGENT_USER_AGENT = 'mihomo/1.19.24';

/**
 * 订阅链接的拉取方式：主控直连（多 UA 协商），或由手动选择的节点（Agent）以固定 mihomo UA 拉取后回传，
 * 用于主控无法直连的订阅（地区或服务器 IP 限制）。与 proxy-providers 模式互斥。
 */
export function FetchMethodField({
  source,
  onChange,
}: {
  source: SavedSource;
  onChange: (patch: Partial<SavedSource>) => void;
}) {
  const clients = useClientList();
  const viaAgent = source.fetchClientId !== undefined;
  const list = clients.data ?? [];
  const selected = list.find((client) => client.id === source.fetchClientId);
  const disabled = source.useProxyProviders === true;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-control bg-inset/40 px-3.5 py-3 ring-1 ring-inset ring-line-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-13 font-medium">拉取方式</span>
        <ChoiceGroup label="订阅拉取方式" className="gap-1.5">
          <ChoiceChip
            label="主控直接拉取"
            selected={!viaAgent}
            disabled={disabled}
            onClick={() => onChange({ fetchClientId: undefined })}
          />
          <ChoiceChip
            label="通过节点拉取"
            selected={viaAgent}
            disabled={disabled}
            onClick={() => onChange({ fetchClientId: source.fetchClientId ?? '' })}
          />
        </ChoiceGroup>
      </div>
      {viaAgent && (
        <SelectMenu
          value={source.fetchClientId ?? ''}
          ariaLabel="拉取订阅的节点"
          placeholder={clients.isPending ? '正在读取节点…' : '选择拉取节点'}
          className="h-8"
          options={list.map((client) => ({
            value: client.id,
            label: (
              <span className="flex min-w-0 items-center gap-2">
                <StatusDot
                  tint={client.online ? 'teal' : 'rose'}
                  label={client.online ? '在线' : '离线'}
                  hollow={!client.online}
                />
                <span className="truncate">{client.name}</span>
                {client.agentVersion && (
                  <span className="shrink-0 font-mono text-11 text-fg-3">v{client.agentVersion}</span>
                )}
              </span>
            ),
          }))}
          onChange={(fetchClientId) => onChange({ fetchClientId })}
        />
      )}
      <p className="text-12 text-pretty text-fg-3">
        {disabled
          ? 'proxy-providers 模式由客户端自行拉取，不经过主控或节点。'
          : viaAgent
            ? !source.fetchClientId
              ? '请选择拉取节点；未选择时仍由主控直接拉取。'
              : selected && !selected.online
                ? '所选节点当前离线：导入与刷新会暂时失败并保留上次的节点，节点上线后自动恢复。'
                : `由所选节点使用 ${AGENT_USER_AGENT} 拉取订阅后回传主控，适合限制服务器 IP 或地区的订阅。节点只访问公网地址。`
            : '主控依次尝试多个常见客户端 UA 拉取订阅。'}
      </p>
    </div>
  );
}
