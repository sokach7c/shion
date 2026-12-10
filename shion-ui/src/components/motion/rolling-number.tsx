import { cn } from '@/lib/utils';

const digits = Array.from({ length: 10 }, (_, i) => i);

/** Odometer-style figure: digits roll into place, other characters sit still. */
export function RollingNumber({ value, className }: { value: string; className?: string }) {
  let di = 0;
  return (
    <span className={cn('roll-number inline-flex tnum', className)} data-animate="true">
      <span className="sr-only">{value}</span>
      {Array.from(value).map((ch, i) => {
        if (/\d/.test(ch)) {
          const idx = di++;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: 字符位置即身份，位置不变时数字滚动到新值
            <span key={i} className="roll-digit" aria-hidden="true">
              <span className="roll-strip" style={{ ['--d' as string]: ch, ['--i' as string]: idx }}>
                {digits.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          );
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: 字符位置即身份
          <span key={i} aria-hidden="true" className="whitespace-pre">
            {ch === ' ' ? ' ' : ch}
          </span>
        );
      })}
    </span>
  );
}
