import { CheckIcon as Check, ChevronDownIcon as ChevronDown, ShuffleIcon as Shuffle } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type KeyboardEvent, type ReactElement, useState } from 'react';
import type { GroupType, LoadBalanceStrategy } from '@/apis/clash';
import { FormField } from '@/components/form/controls';
import { SwitchField } from '@/components/form/option-fields';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogFooter, DialogHeader, DialogRoot, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuRoot,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@/components/ui/menu';
import { useOpenSession } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import {
  findListener,
  groupTypeLabel,
  type ListenerTarget,
  type NameDraft,
  strategyLabels,
  typeLabels,
} from '@/pages/clash/editor/state/groups';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { collectListenerPorts, useBaseListenerPorts } from '@/pages/clash/editor/state/use-editor-actions';

/** 菜单沿用全局弹层样式，仅保留该常量以兼容调用方 */
export const menuContentClass = '';
export const menuItemClass = 'gap-2 text-12 text-fg ';

// ---- 名称 + emoji ----

const EMOJI_PALETTE = '🧩 🚀 ⚡ 🤖 🎯 🔍 🛡️ 🌐 📡 🔗 💎 ✨ 🇺🇸 🇭🇰 🇯🇵 🇸🇬 🇰🇷 🇹🇼 🇬🇧 🇩🇪';
const EMOJI_ROWS = [
  '😀 😎 🥳 🤔 🧐 🤓 😴 😈 👻 👽 🤖 🎃 👋 👍 👏 🙌 💪 🧠 👀',
  '🐶 🐱 🦊 🐻 🐼 🐯 🦁 🐸 🐵 🐧 🦅 🦉 🐺 🦄 🐝 🦋 🐢 🐍 🐙 🦈 🐳 🐬',
  '🌵 🌲 🌴 🌱 🍀 🍁 🍄 🌸 🌻 🌙 🌍 🌏 🪐 💫 ⭐ 🌟 🔥 💥 ☄️ ☀️ ❄️ 🌈 💧 🌊',
  '🍎 🍊 🍋 🍉 🍇 🍓 🍒 🍑 🥝 🥑 🌶️ 🍔 🍟 🍕 🌮 🍣 🍜 🍩 🍪 🎂 ☕ 🍵 🧋',
  '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🏸 🥊 🎮 🕹️ 🎲 🧸 🎭 🎨 🎼 🎵 🎧 🎤 🎸 🎹 🥁',
  '📱 💻 🖥️ ⌨️ 💾 💿 🎥 🎬 📺 📷 🔦 💡 📚 📰 🏷️ 💰 💳 💹 📧 📦 📝 💼 📁 📅 📈 📊 📌 📎',
  '🔒 🔓 🔑 🔨 🛠️ ⚔️ 💣 🔧 ⚙️ ⚖️ ⛓️ 🧲 🧪 🔬 🔭 💊 🚗 🚕 🚌 🏎️ 🚲 🚨 🚄 ✈️ 🛰️ 🛸 🚁 ⛵ 🚢 ⚓',
  '🗺️ 🗽 🗼 🏰 🎡 🏖️ 🏝️ 🌋 🏔️ 🏕️ 🏠 🏢 🏦 🏨 🏫 ⛩️ 🌅 🌄 🎆',
  '🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟥 🟦 🟩 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 ♻️ ✅ ❌ ⭕ ❓ ❗ 🔀 🔁 ▶️ ⏸️ ⏹️',
  '🇺🇳 🇺🇸 🇨🇳 🇭🇰 🇲🇴 🇹🇼 🇯🇵 🇰🇷 🇸🇬 🇲🇾 🇹🇭 🇻🇳 🇵🇭 🇮🇩 🇮🇳 🇦🇺 🇳🇿 🇬🇧 🇩🇪 🇫🇷 🇳🇱 🇪🇸 🇮🇹 🇨🇭 🇸🇪 🇳🇴 🇫🇮 🇵🇱 🇨🇦 🇲🇽 🇧🇷 🇦🇷 🇿🇦 🇦🇪 🇹🇷 🇮🇱 🇷🇺 🇺🇦',
];
const EMOJI_LIBRARY = Array.from(
  new Set([EMOJI_PALETTE, ...EMOJI_ROWS].flatMap((row) => row.split(/\s+/).filter(Boolean))),
);

export function NameEditor({
  value,
  onChange,
  placeholder = '代理组名称',
  autoFocus,
  className,
  onKeyDown,
}: {
  value: NameDraft;
  onChange: (value: NameDraft) => void;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [query, setQuery] = useState('');
  const emojis = query.trim() ? EMOJI_LIBRARY.filter((e) => e.includes(query.trim())) : EMOJI_LIBRARY;
  const random = () => {
    const pool = EMOJI_LIBRARY.filter((e) => e !== value.emoji);
    return pool[Math.floor(Math.random() * pool.length)] ?? '🧩';
  };
  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-1', className)}>
      <div className="relative h-7 w-[51px] shrink-0">
        <Input
          value={value.emoji}
          onChange={(e) => onChange({ ...value, emoji: e.target.value.trim() })}
          className="w-full pr-5 pl-2 text-center"
          title="emoji"
          aria-label="emoji"
        />
        <MenuRoot>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className="absolute top-1/2 right-1 w-4 shrink-0 -translate-y-1/2 rounded-xs text-fg-3 hover:text-fg [&_svg]:size-3"
                title="选择 emoji"
                aria-label="选择 emoji"
              />
            }
          >
            <HugeiconsIcon aria-hidden="true" icon={ChevronDown} />
          </MenuTrigger>
          <MenuContent align="start" className="w-72 p-2">
            <MenuGroup>
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                className="mb-2"
                placeholder="搜索 emoji"
                aria-label="搜索 emoji"
              />
              <div className="grid max-h-64 grid-cols-8 gap-1 overflow-y-auto pr-1">
                <MenuItem
                  className="flex h-8 items-center justify-center p-0 text-fg"
                  title="随机 emoji"
                  aria-label="随机 emoji"
                  onClick={() => onChange({ ...value, emoji: random() })}
                >
                  <HugeiconsIcon aria-hidden="true" icon={Shuffle} className="h-3.5 w-3.5" />
                </MenuItem>
                {emojis.map((emoji) => (
                  <MenuItem
                    key={emoji}
                    className="flex h-8 items-center justify-center p-0 text-14"
                    onClick={() => onChange({ ...value, emoji })}
                  >
                    {emoji}
                  </MenuItem>
                ))}
              </div>
            </MenuGroup>
          </MenuContent>
        </MenuRoot>
      </div>
      <Input
        value={value.name}
        onChange={(e) => onChange({ ...value, name: e.target.value })}
        className="min-w-0 flex-1"
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

// ---- 类型菜单 ----

function Mark({ selected }: { selected: boolean }) {
  return (
    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
      {selected && <HugeiconsIcon aria-hidden="true" icon={Check} className="h-3.5 w-3.5 text-accent-text" />}
    </span>
  );
}

export function GroupTypeMenu({
  value,
  strategy,
  onChange,
  trigger,
}: {
  value: GroupType;
  strategy?: LoadBalanceStrategy;
  onChange: (next: { groupType: GroupType; strategy?: LoadBalanceStrategy }) => void;
  trigger?: ReactElement;
}) {
  const current = strategy ?? 'consistent-hashing';
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          trigger ?? (
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-between rounded-control bg-surface text-fg hover:bg-hover"
            />
          )
        }
      >
        {!trigger && (
          <>
            <span className="truncate">{groupTypeLabel(value, strategy)}</span>
            <HugeiconsIcon aria-hidden="true" icon={ChevronDown} className="h-3.5 w-3.5 text-fg-3" />
          </>
        )}
      </MenuTrigger>
      <MenuContent className={cn(menuContentClass, 'min-w-44')} align="start">
        <MenuGroup>
          {(['select', 'url-test', 'fallback'] as const).map((type) => (
            <MenuItem key={type} className={menuItemClass} onClick={() => onChange({ groupType: type })}>
              <Mark selected={value === type} />
              <span>{typeLabels[type]}</span>
            </MenuItem>
          ))}
          <MenuSub>
            <MenuSubTrigger className={menuItemClass}>
              <Mark selected={value === 'load-balance'} />
              <span>负载均衡</span>
            </MenuSubTrigger>
            <MenuSubContent className={menuContentClass}>
              {(Object.keys(strategyLabels) as LoadBalanceStrategy[]).map((next) => (
                <MenuItem
                  key={next}
                  className={menuItemClass}
                  onClick={() => onChange({ groupType: 'load-balance', strategy: next })}
                >
                  <Mark selected={value === 'load-balance' && current === next} />
                  <span>{strategyLabels[next]}</span>
                </MenuItem>
              ))}
            </MenuSubContent>
          </MenuSub>
          {(['direct-first', 'reject-first'] as const).map((type) => (
            <MenuItem key={type} className={menuItemClass} onClick={() => onChange({ groupType: type })}>
              <Mark selected={value === type} />
              <span>{typeLabels[type]}</span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </MenuRoot>
  );
}

// ---- 摘要 ----

type Tone = 'muted' | 'accent' | 'success' | 'info' | 'warning';
const toneClass: Record<Tone, string> = {
  muted: 'text-fg-3',
  accent: 'text-accent-text',
  success: 'text-teal',
  info: 'text-sky',
  warning: 'text-amber',
};

export function GroupSummary({
  items,
  disabled,
  className,
}: {
  items: { label: string; tone?: Tone; separator?: 'dot' | 'arrow' }[];
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'max-w-full min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-12 leading-none text-fg-3',
        className,
      )}
    >
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 同名项按位置区分
        <span key={`${item.label}:${index}`} className="inline-flex max-w-full min-w-0 items-center gap-1">
          {index > 0 && <span className="shrink-0 text-fg-3">{item.separator === 'arrow' ? '→' : '·'}</span>}
          <span className={cn('min-w-0 break-words', disabled ? 'text-fg-3' : toneClass[item.tone ?? 'muted'])}>
            {item.label}
          </span>
        </span>
      ))}
    </div>
  );
}

// ---- 高级设置（类型 / 测速 / 监听端口） ----

export type GroupSettingsValue = {
  groupType: GroupType;
  strategy?: LoadBalanceStrategy;
  testUrl?: string;
  listener: { port: number; allowLan: boolean } | null;
};

function SettingsForm({
  name,
  initial,
  target,
  onSave,
  onClose,
}: {
  name: string;
  initial: Omit<GroupSettingsValue, 'listener'>;
  target: ListenerTarget;
  onSave: (value: GroupSettingsValue) => void;
  onClose: () => void;
}) {
  const binding = useEditorStore((s) => findListener(s.config.groupListeners, target));
  const sharedDefault = useEditorStore((s) => s.config.sharedHealthChecks === true);
  const patchConfig = useEditorStore((s) => s.patchConfig);
  const [type, setType] = useState(initial.groupType);
  const [strategy, setStrategy] = useState(initial.strategy);
  const [testUrl, setTestUrl] = useState(initial.testUrl ?? '');
  const [shared, setShared] = useState(sharedDefault);
  const [listenerOn, setListenerOn] = useState(Boolean(binding));
  const [port, setPort] = useState(binding ? String(binding.port) : '');
  const [allowLan, setAllowLan] = useState(binding?.allowLan === true);
  const config = useEditorStore((s) => s.config);
  const basePorts = useBaseListenerPorts(listenerOn);
  const testUrlError =
    testUrl.trim() && !/^https?:\/\/\S+$/i.test(testUrl.trim()) ? '测速地址需为 http(s) 链接' : undefined;
  let portError: string | undefined;
  if (listenerOn) {
    const value = Number(port.trim());
    if (!port.trim()) portError = '请输入端口';
    else if (!Number.isInteger(value) || value < 1 || value > 65535) portError = '端口需为 1-65535 的整数';
    else if (basePorts.isPending) portError = '正在检查端口冲突…';
    else if (basePorts.error) portError = basePorts.error.message;
    else {
      const conflict = collectListenerPorts(config, basePorts.data, { target }).get(value);
      if (conflict) portError = `端口已被${conflict}占用`;
    }
  }
  const canSave = !testUrlError && !portError;
  const save = () => {
    if (!canSave) return;
    if (type === 'url-test' && shared !== sharedDefault) patchConfig({ sharedHealthChecks: shared });
    onSave({
      groupType: type,
      strategy: type === 'load-balance' ? (strategy ?? 'consistent-hashing') : undefined,
      testUrl: testUrl.trim() || undefined,
      listener: listenerOn ? { port: Number(port), allowLan } : null,
    });
    onClose();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 break-words text-fg">{name} · 高级设置</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col gap-5">
        <FormField label="代理组类型">
          <GroupTypeMenu
            value={type}
            strategy={strategy}
            onChange={(next) => {
              setType(next.groupType);
              if (next.strategy) setStrategy(next.strategy);
            }}
          />
        </FormField>
        {type === 'url-test' && (
          <div className="flex flex-col gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
            <FormField label="测速地址" description="仅用于当前代理组；留空沿用默认测速地址。" error={testUrlError}>
              <Input
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="https://www.gstatic.com/generate_204"
              />
            </FormField>
            <SwitchField
              label="共享健康检查"
              checked={shared}
              onCheckedChange={setShared}
              appearance="plain"
              density="compact"
            />
          </div>
        )}
        <div className="flex flex-col gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
          <SwitchField
            label="监听端口"
            appearance="plain"
            description="为该策略组打开一个 mixed 入站端口，流量固定走此组"
            checked={listenerOn}
            onCheckedChange={setListenerOn}
            density="compact"
          />
          {(listenerOn || port.trim() !== '') && (
            <div className="flex flex-col gap-3">
              <FormField label="端口" error={portError}>
                <Input
                  value={port}
                  inputMode="numeric"
                  placeholder="例如 7891"
                  onChange={(e) => setPort(e.target.value)}
                />
              </FormField>
              <SwitchField
                label="允许其他设备访问"
                checked={allowLan}
                onCheckedChange={setAllowLan}
                density="compact"
              />
              {allowLan && (
                <div className="rounded-pill bg-amber/10 p-2 text-12 leading-relaxed text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)]">
                  开启后监听 0.0.0.0，如果你的端口能从公网访问，任何人都可以使用你的节点。
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <DialogFooter className="gap-2">
        <Button variant="ghost" size="sm" className="text-fg-3 hover:text-fg" onClick={onClose}>
          取消
        </Button>
        <Button variant="strong" size="sm" disabled={!canSave} onClick={save}>
          保存
        </Button>
      </DialogFooter>
    </>
  );
}

export function GroupSettingsDialog({
  open,
  onOpenChange,
  name,
  initial,
  target,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  initial: Omit<GroupSettingsValue, 'listener'>;
  target: ListenerTarget;
  onSave: (value: GroupSettingsValue) => void;
}) {
  // 关闭退场时表单留在原处（避免闪成空框），每次打开换新 key 重新开始
  const session = useOpenSession(open);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] sm:max-w-md">
        {session > 0 && (
          <SettingsForm
            key={session}
            name={name}
            initial={initial}
            target={target}
            onSave={onSave}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </DialogRoot>
  );
}
