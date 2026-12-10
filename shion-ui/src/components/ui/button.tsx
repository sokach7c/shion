import { Button as BaseButton } from '@base-ui/react/button';
import type { ComponentPropsWithRef, ReactElement } from 'react';
import { Link, type LinkProps } from 'react-router';
import { cn } from '@/lib/utils';

type Variant = 'primary' | 'strong' | 'outline' | 'ghost' | 'danger';
type Size = 'xs' | 'sm' | 'md' | 'lg' | 'icon-xs' | 'icon-sm' | 'icon';

interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: Variant;
  size?: Size;
  /** Render as another element (e.g. `<a>`); set `nativeButton={false}` for non-buttons. */
  render?: ReactElement;
  nativeButton?: boolean;
}

/**
 * Filled variants (primary / strong / danger) carry their own `on-*` foreground so the
 * label stays legible on the fill in both themes; outline and ghost sit on the surface
 * and use the regular foreground (white in dark mode).
 */
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent shadow-control hover:bg-accent-hover active:bg-accent-active',
  strong: 'bg-strong text-fg-on-strong shadow-control hover:bg-strong-hover',
  outline:
    'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:shadow-[inset_0_0_0_1px_var(--line-strong)] active:bg-active',
  ghost: 'text-fg hover:bg-hover active:bg-active',
  danger:
    'bg-rose text-on-rose shadow-control hover:bg-[color-mix(in_oklab,var(--data-rose)_88%,black)] active:bg-[color-mix(in_oklab,var(--data-rose)_80%,black)]',
};

const sizes: Record<Size, string> = {
  xs: 'h-6 gap-1 px-2 text-12 [&_svg]:size-3',
  sm: 'h-7 px-2.5 text-13 [&_svg]:size-4',
  md: 'h-8 px-3 text-13 [&_svg]:size-4',
  /** Standalone forms such as sign-in. */
  lg: 'h-9 px-3.5 text-13 [&_svg]:size-4',
  /** Square, icon-only. Pass `aria-label`. */
  'icon-xs': 'size-6 [&_svg]:size-3.5',
  'icon-sm': 'size-7 [&_svg]:size-4',
  icon: 'size-8 [&_svg]:size-4',
};

const baseClass =
  'relative inline-flex shrink-0 pressable items-center justify-center gap-1.5 rounded-control font-medium whitespace-nowrap outline-none select-none disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45';

/** Classes for anything that should look like a button (links, triggers). */
export function buttonClass({ variant = 'outline', size = 'sm' }: { variant?: Variant; size?: Size } = {}) {
  return cn(baseClass, variants[variant], sizes[size]);
}

export function Button({ variant = 'outline', size = 'sm', className, type = 'button', ...rest }: ButtonProps) {
  return <BaseButton type={type} className={cn(buttonClass({ variant, size }), className)} {...rest} />;
}

interface IconButtonProps extends ComponentPropsWithRef<'button'> {
  label: string;
  /** `bare` leaves size, shape and colors to `className` (inline glyph buttons). */
  size?: 'xs' | 'sm' | 'md' | 'bare';
}

/** Square icon-only button used in bars and toolbars. */
export function IconButton({ label, size = 'sm', className, type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <BaseButton
      type={type}
      aria-label={label}
      className={cn(
        'relative inline-flex shrink-0 pressable items-center justify-center outline-none disabled:pointer-events-none disabled:opacity-45',
        size !== 'bare' &&
          'rounded-control text-fg-3 hover:bg-hover hover:text-fg active:bg-active data-popup-open:bg-active data-popup-open:text-fg',
        size === 'xs' && 'size-6 [&_svg]:size-3.5',
        size === 'sm' && 'size-7 [&_svg]:size-4',
        size === 'md' && 'size-8 [&_svg]:size-4',
        className,
      )}
      {...rest}
    >
      {children}
    </BaseButton>
  );
}

type ButtonLinkProps = LinkProps & { variant?: Variant; size?: Size };

/** Router link styled as a button. */
export function ButtonLink({ variant, size, className, ...rest }: ButtonLinkProps) {
  return <Link className={cn(buttonClass({ variant, size }), className as string | undefined)} {...rest} />;
}
