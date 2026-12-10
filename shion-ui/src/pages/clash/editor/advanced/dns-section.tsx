import { GlobeIcon as Globe, TriangleAlertIcon as TriangleAlert } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { CodeEditor } from '@/components/code-editor';
import { Tag } from '@/components/display/cells';
import { SectionHeader, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import { useEditorStore } from '@/pages/clash/editor/state/store';

const placeholder = `# 基础配置
mixed-port: 7890
allow-lan: false
...
# DNS 配置
dns:
  enable: true
  ...`;

export function DnsSection({
  isExpanded,
  onToggle,
  error,
}: {
  isExpanded: boolean;
  onToggle: () => void;
  error: string | null;
}) {
  const dnsYaml = useEditorStore((s) => s.config.dnsYaml ?? '');
  const update = useEditorStore((s) => s.update);
  // 直接读写编辑器状态，撤销 / 重做或套用模板后的外部变化自然生效
  const commit = (value: string) =>
    update(({ config }) => ({ config: { ...config, dnsYaml: value } }), { history: false });
  return (
    <div>
      <SectionHeader
        icon={Globe}
        title="基础和DNS配置"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={<Tag mono>YAML</Tag>}
      />
      {isExpanded && (
        <div className={sectionBody()}>
          <CodeEditor
            value={dnsYaml}
            onChange={commit}
            ariaLabel="基础和 DNS 配置 YAML"
            height="max(400px, min(720px, calc(100dvh - 260px)))"
            placeholder={placeholder}
          />
          {error && (
            <div
              role="alert"
              className="mt-2 flex rise-in items-start gap-2 rounded-control bg-rose/10 p-3 text-12 text-rose ring-1 ring-inset ring-rose/25"
            >
              <HugeiconsIcon
                aria-hidden="true"
                icon={TriangleAlert}
                className="mt-0.5 h-4 w-4 flex-shrink-0 text-rose"
              />
              <span className="break-words whitespace-pre-wrap">{error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
