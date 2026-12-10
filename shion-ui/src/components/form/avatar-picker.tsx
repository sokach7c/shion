import { Camera01Icon as Camera, LoaderCircleIcon as LoaderCircle } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useRef, useState } from 'react';
import { UserAvatar } from '@/components/display/user-avatar';
import { cn } from '@/lib/utils';
import { AVATAR_TYPES, toAvatarDataUrl } from '@/utils/avatar';
import { errorMessage } from '@/utils/errors';

interface AvatarPickerProps {
  value: string | null;
  /** Name for the fallback monogram. */
  name: string;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  /** Reports images that cannot be used. */
  onError: (message: string) => void;
  size?: number;
  /** `stacked`: avatar above the actions; `inline`: avatar beside them with a format hint. */
  layout?: 'stacked' | 'inline';
  className?: string;
}

/**
 * Large avatar that is itself the upload target (click or Enter), with a camera badge,
 * plus text actions underneath. Images are cropped square and stored inline.
 */
export function AvatarPicker({
  value,
  name,
  onChange,
  disabled,
  onBusyChange,
  onError,
  size = 72,
  layout = 'stacked',
  className,
}: AvatarPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const setPending = (next: boolean) => {
    setBusy(next);
    onBusyChange?.(next);
  };
  const locked = disabled || busy;
  const pick = () => input.current?.click();

  return (
    <div
      className={cn('flex', layout === 'stacked' ? 'flex-col items-center gap-2' : 'items-center gap-3.5', className)}
    >
      <input
        ref={input}
        type="file"
        accept={AVATAR_TYPES.join(',')}
        className="hidden"
        aria-label="选择头像图片"
        disabled={locked}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          setPending(true);
          try {
            onChange(await toAvatarDataUrl(file));
          } catch (error) {
            onError(errorMessage(error, '无法读取图片'));
          } finally {
            setPending(false);
          }
        }}
      />
      <button
        type="button"
        onClick={pick}
        disabled={locked}
        aria-label={value ? '更换头像' : '上传头像'}
        title={value ? '更换头像' : '上传头像'}
        className="group/avatar relative rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-overlay)] disabled:cursor-not-allowed"
        style={{ width: size, height: size }}
      >
        <UserAvatar
          name={name || '用户'}
          src={value}
          size={size}
          className="shadow-[0_0_0_1px_var(--line),0_6px_16px_-8px_rgb(0_0_0/0.35)]"
        />
        {/* Hover veil: always dark, so the glyph stays white in both themes. */}
        <span
          aria-hidden="true"
          className={cn(
            'absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white transition-opacity duration-150',
            busy
              ? 'opacity-100'
              : 'opacity-0 group-hover/avatar:opacity-100 group-focus-visible/avatar:opacity-100 group-disabled/avatar:opacity-0',
          )}
        >
          {busy ? (
            <HugeiconsIcon aria-hidden="true" icon={LoaderCircle} className="size-5 animate-spin" strokeWidth={1.75} />
          ) : (
            <HugeiconsIcon aria-hidden="true" icon={Camera} className="size-5" strokeWidth={1.75} />
          )}
        </span>
        <span
          aria-hidden="true"
          className="absolute right-0 bottom-0 flex size-6 items-center justify-center rounded-full bg-raised text-fg-2 shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.2)] transition-colors group-hover/avatar:text-fg"
        >
          <HugeiconsIcon aria-hidden="true" icon={Camera} className="size-3" strokeWidth={2} />
        </span>
      </button>
      <div className={cn('flex text-12', layout === 'inline' ? 'min-w-0 flex-col gap-0.5' : 'items-center')}>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={pick}
            disabled={locked}
            className="rounded-xs font-medium text-fg-2 transition-colors outline-none hover:text-fg disabled:opacity-45"
          >
            {busy ? '处理中…' : value ? '更换头像' : '上传头像'}
          </button>
          {value && (
            <>
              <span className="text-fg-4" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => onChange(null)}
                disabled={locked}
                className="rounded-xs text-fg-3 transition-colors outline-none hover:text-rose disabled:opacity-45"
              >
                移除
              </button>
            </>
          )}
        </div>
        {layout === 'inline' && <p className="text-fg-3">PNG、JPEG 或 WebP，自动裁切为正方形。</p>}
      </div>
    </div>
  );
}
