import { Monogram } from '@/components/display/monogram';
import { cn } from '@/lib/utils';
import { hueOf, initialsOf } from '@/utils/avatar';

interface UserAvatarProps {
  /** Name used for the label, initials and tint. */
  name: string;
  /** Uploaded image (data URL); falls back to a monogram. */
  src?: string | null;
  size?: number;
  className?: string;
}

/** Round avatar for console accounts: the uploaded image, or a tinted monogram. */
export function UserAvatar({ name, src, size = 20, className }: UserAvatarProps) {
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        width={size}
        height={size}
        draggable={false}
        className={cn('shrink-0 rounded-full object-cover shadow-[0_0_0_1px_var(--line-subtle)]', className)}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <Monogram
      label={name}
      initials={initialsOf(name)}
      hue={hueOf(name)}
      size={size}
      shape="circle"
      className={className}
    />
  );
}
