import {
  PlusIcon as Plus,
  RadioTowerIcon as RadioTower,
  SearchRemoveIcon as SearchRemove,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { EmptyState } from '@/components/feedback/notice';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { SortableList } from '@/components/ui/sortable-list';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { InboundEditor } from '@/pages/clients/detail/xray/inbounds/inbound-editor';
import { InboundRow, rowGrid } from '@/pages/clients/detail/xray/inbounds/inbound-row';
import { useXrayMetricSummary } from '@/pages/clients/detail/xray/inbounds/metrics-panel';
import { PageBar } from '@/pages/clients/detail/xray/shared';
import { clientLinkHost, type Client as Server } from '@/services/clients/model';
import { listenerConflict } from '@/services/xray/diff';
import { protocolLabels, validateInbound } from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { xrayActions } from '@/services/xray/store';
import type { XrayInbound } from '@/services/xray/types';
import { confirmDialog } from '@/stores/confirmation';

type InboundFilter = 'all' | 'enabled' | 'disabled';

/** 入站：可搜索、筛选的全宽列表，拖拽调整顺序，展开查看速度、连接参数与用户授权说明。 */
export function InboundsView({ server }: { server: Server }) {
  useXrayMetricSummary(server.id);
  const config = useXrayConfig(server.id);
  const actions = xrayActions(server.id);
  const [editing, setEditing] = useState<XrayInbound | 'new' | null>(null);
  const [filter, setFilter] = useState<InboundFilter>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const host = clientLinkHost(server);
  const enabledCount = config.inbounds.filter((item) => item.enable).length;
  const needle = query.trim().toLowerCase();
  const visible = config.inbounds.filter(
    (item) =>
      (filter === 'all' || (filter === 'enabled' ? item.enable : !item.enable)) &&
      (!needle ||
        [item.tag, item.remark, protocolLabels[item.protocol], String(item.port)].some((text) =>
          text.toLowerCase().includes(needle),
        )),
  );
  const narrowed = visible.length !== config.inbounds.length;
  const listeners = [...config.inbounds, ...(config.forwards ?? [])];

  async function remove(inbound: XrayInbound) {
    const ok = await confirmDialog({
      title: `删除入站 ${inbound.tag}？`,
      description: '被套餐、路由或跨客户端配置引用时不能删除。请先解除关联；远端撤除仍需显式发布。',
      confirmText: '删除入站',
      variant: 'destructive',
    });
    if (!ok) return;
    if (!(await actions.removeInbound(inbound))) return;
  }

  const toggle = (id: string) =>
    setExpanded((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

  return (
    <section aria-label="入站" className="flex flex-col gap-3">
      <PageBar
        actions={
          <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5" onClick={() => setEditing('new')}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} className="size-3.5" />
            新建入站
          </Button>
        }
      >
        <TableSearch
          value={query}
          onChange={setQuery}
          placeholder="搜索标签、备注、协议或端口…"
          label="搜索入站"
          clearLabel="清除搜索"
        />
        <SegmentFilter
          label="筛选入站"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '全部', count: config.inbounds.length },
            { value: 'enabled', label: '启用', count: enabledCount },
            { value: 'disabled', label: '停用', count: config.inbounds.length - enabledCount },
          ]}
        />
      </PageBar>

      {config.inbounds.length === 0 ? (
        <EmptyState
          icon={RadioTower}
          title="还没有入站"
          description="新建入站并发布后，将入站加入套餐并分配给用户，即可通过用户订阅连接。推荐 VLESS + REALITY。"
          action={
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditing('new')}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} />
              新建入站
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          size="sm"
          icon={SearchRemove}
          description="没有符合条件的入站。"
          action={
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              清除筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-card shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <div
            className={cn(rowGrid, 'hidden border-b border-line bg-inset/60 px-3 py-1.5 text-11 text-fg-3 md:grid')}
            aria-hidden
          >
            <span />
            <span />
            <span>入站</span>
            <span>端口</span>
            <span className="hidden xl:block">传输</span>
            <span className="hidden xl:block">安全</span>
            <span>实时速率</span>
            <span>启用</span>
          </div>
          <SortableList
            label="入站列表"
            items={visible}
            disabled={narrowed}
            getLabel={(item) => item.tag}
            onReorder={(next) => actions.reorderInbounds(next)}
            className="flex flex-col [&>li+li]:border-t [&>li+li]:border-line-subtle"
          >
            {(inbound) => (
              <InboundRow
                serverId={server.id}
                inbound={inbound}
                host={host}
                conflict={
                  inbound.enable &&
                  !!listenerConflict(
                    inbound,
                    listeners.filter((item) => item !== inbound),
                  )
                }
                expanded={expanded.includes(inbound.id)}
                onExpand={() => toggle(inbound.id)}
                onEdit={() => setEditing(inbound)}
                onChange={(next) => {
                  const invalid =
                    next.enable &&
                    validateInbound(
                      next,
                      config.inbounds.filter((item) => item.id !== next.id),
                      config.forwards,
                    );
                  if (invalid) return toast.error(invalid.message);
                  actions.saveInbound(next);
                }}
                onDelete={() => void remove(inbound)}
              />
            )}
          </SortableList>
        </div>
      )}
      {narrowed && visible.length > 0 && (
        <p className="text-12 text-fg-3">筛选或搜索时不能拖拽排序，清除后可调整顺序。</p>
      )}

      {editing && (
        <InboundEditor
          serverId={server.id}
          serverName={server.name}
          serverCountry={server.country}
          serverProvider={server.provider}
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          others={config.inbounds.filter((item) => editing === 'new' || item.id !== editing.id)}
          forwards={config.forwards}
          sniffDefault={config.settings.sniffingDefault}
          onClose={() => setEditing(null)}
          onSave={async (inbound, _created, base) => {
            if (!(await xrayActions(server.id, base).saveInbound(inbound))) return;
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}
