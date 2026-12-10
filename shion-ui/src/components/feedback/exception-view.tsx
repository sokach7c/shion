import { type ReactNode, useId } from 'react';
import { cn } from '@/lib/utils';

interface ExceptionViewProps {
  /** Short code shown large, e.g. "404". */
  code?: string;
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Use `h2` when the page already has its own `h1`. */
  headingLevel?: 'h1' | 'h2';
}

/** Centered message for error, empty and access states that replace a whole page. */
export function ExceptionView({
  code,
  icon,
  title,
  description,
  actions,
  className,
  headingLevel: Heading = 'h1',
}: ExceptionViewProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={cn('flex flex-1 flex-col items-center justify-center px-6 py-16 text-center', className)}
    >
      {icon && (
        <span className="mb-4 inline-flex size-10 items-center justify-center rounded-card bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line)] [&_svg]:size-5">
          {icon}
        </span>
      )}
      {code && <p className="mb-2 font-mono text-12 tracking-[0.2em] text-fg-3">{code}</p>}
      <Heading id={titleId} className="text-20 font-medium text-fg">
        {title}
      </Heading>
      {description && <p className="mt-1.5 max-w-sm text-13 text-fg-3">{description}</p>}
      {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </section>
  );
}
