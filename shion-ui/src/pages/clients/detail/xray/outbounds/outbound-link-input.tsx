import { useId, useState } from 'react';
import { SelectMenu } from '@/components/form/controls';
import { CodeTextarea } from '@/components/form/fields';
import { Button } from '@/components/ui/button';
import { type ImportItem, parseShareLinks } from '@/services/xray/link-import';
import { configurationNames } from '@/services/xray/model';
import type { XrayOutbound } from '@/services/xray/types';

/** 只解析本地文本并填充草稿，不请求链接、不保存配置。 */
export function OutboundLinkInput({
  existing,
  onApply,
  disabled = false,
}: {
  existing: XrayOutbound[];
  onApply: (outbound: XrayOutbound) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [items, setItems] = useState<ImportItem[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  function apply(item: ImportItem) {
    if (!item.ok) {
      setError(item.error);
      return;
    }
    const names = configurationNames(item.outbound, existing, 'out');
    onApply({ ...item.outbound, tag: names.tag, remark: item.outbound.remark || names.remark });
    setSelected(item.key);
    setError(null);
    setMessage('已填充下方配置，请核对后保存。');
  }
  function parse() {
    const parsed = parseShareLinks(text, existing);
    setItems(parsed);
    setSelected('');
    setMessage('');
    setError(null);
    if (!parsed.length) {
      setError('请先粘贴节点分享链接。');
      return;
    }
    if (parsed.length === 1) {
      apply(parsed[0]);
      return;
    }
    if (!parsed.some((item) => item.ok)) {
      setError(
        parsed
          .filter((item) => !item.ok)
          .map((item) => item.error)
          .join('；'),
      );
      return;
    }
    setMessage('识别到多条链接，请选择要填充的出站。');
  }
  return (
    <section className="flex flex-col gap-2 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <label htmlFor={id} className="text-13 font-medium">
        从链接填写
      </label>
      <div className="flex items-start gap-2">
        <CodeTextarea
          id={id}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setItems([]);
            setError(null);
            setMessage('');
          }}
          disabled={disabled}
          rows={2}
          spellCheck={false}
          placeholder="粘贴 vless://、vmess://、trojan://、ss://、hy2://、socks5:// 或 http:// 节点链接"
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="outline" disabled={disabled || !text.trim()} onClick={parse}>
          解析
        </Button>
      </div>
      {items.length > 1 && (
        <SelectMenu
          value={selected}
          onChange={(key) => {
            const item = items.find((item) => item.key === key);
            if (item) apply(item);
          }}
          options={items
            .filter((item) => item.ok)
            .map((item) => ({
              value: item.key,
              label: item.ok ? `${item.name} · ${item.outbound.address}:${item.outbound.port}` : '',
            }))}
          ariaLabel="选择解析出的节点"
          disabled={disabled}
        />
      )}
      {items.length > 1 && items.some((item) => !item.ok) && (
        <p className="text-12 text-rose">
          {items
            .filter((item) => !item.ok)
            .map((item) => item.error)
            .join('；')}
        </p>
      )}
      <p className={error ? 'text-12 text-rose' : 'text-12 text-fg-3'} aria-live="polite">
        {error || message || '解析仅填充表单，不会自动保存或发布。支持多行链接及 Base64 订阅内容。'}
      </p>
    </section>
  );
}
