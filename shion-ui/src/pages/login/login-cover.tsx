import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useState } from 'react';
import { BrandLockup } from '@/components/display/brand-mark';
import { EASE_OUT } from '@/lib/ease';
import { cn } from '@/lib/utils';
import { ActionSwapText } from '@/pages/login/action-swap';
import { FlightCover } from '@/pages/login/flight-cover';

/**
 * 登录与初始化封面：小方格网格拼出的世界地图与飞线（见 flight-cover.tsx）+ 逐字浮现的标题与轮换关键词。
 * 颜色全部来自主题变量，随明暗主题切换；标题以外均为装饰。
 */

/** 轮换的管理对象，与标题「所有 X，尽在一处掌控」搭配，均为两字。 */
const keywords = ['节点', '线路', '订阅', '流量', '证书'];

/** 逐字浮现：每个字从轻微模糊、下沉处升起。 */
export function RevealText({ text, delay = 0, className }: { text: string; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  if (reduce) return <span className={className}>{text}</span>;
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      {Array.from(text).map((char, index) => (
        <motion.span
          // biome-ignore lint/suspicious/noArrayIndexKey: characters of a fixed string; position is the identity
          key={index}
          aria-hidden
          className="inline-block whitespace-pre"
          initial={{ opacity: 0, y: '0.35em', filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.6, ease: EASE_OUT, delay: delay + index * 0.045 }}
        >
          {char}
        </motion.span>
      ))}
    </span>
  );
}

/** 关键词每 2.4 秒逐字滚动换一个。 */
export function RotatingKeyword() {
  const reduce = useReducedMotion();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (reduce) return;
    const id = window.setInterval(() => setIndex((value) => (value + 1) % keywords.length), 2400);
    return () => window.clearInterval(id);
  }, [reduce]);
  const word = keywords[index];
  return (
    <ActionSwapText value={word} animation="cascade" className="text-accent-text">
      {word}
    </ActionSwapText>
  );
}

export function LoginCover({
  className,
  headerExtra,
  headline,
  description = '部署节点、分发订阅、观测流量，都在同一个控制台中完成。',
}: {
  className?: string;
  headerExtra?: ReactNode;
  headline?: ReactNode;
  description?: string;
}) {
  return (
    <section
      aria-label="Shion"
      className={cn('relative isolate flex flex-col overflow-hidden rounded-panel bg-inset text-fg', className)}
    >
      {/* 氛围光：地图中心一团很淡的主题色 */}
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10"
        style={{
          background:
            'radial-gradient(55% 40% at 50% 45%, light-dark(color-mix(in oklab, var(--accent) 7%, transparent), color-mix(in oklab, var(--accent) 14%, transparent)), transparent 75%)',
        }}
      />
      <FlightCover className="-z-10" />

      <header className="relative flex items-center justify-between gap-3 p-8">
        <BrandLockup size={24} />
        {headerExtra}
      </header>

      <div className="relative mt-auto p-8 pt-24 [background:linear-gradient(to_top,var(--bg-inset)_35%,transparent)] xl:p-10 xl:pt-28">
        <h2 className="max-w-[16em] text-[34px] leading-[42px] font-medium tracking-[-0.025em] text-fg xl:text-[40px] xl:leading-[48px]">
          {headline ?? (
            <>
              <span className="flex flex-wrap items-baseline">
                <RevealText text="所有" />
                <RotatingKeyword />
                <RevealText text="，" delay={0.1} />
              </span>
              <RevealText text="尽在一处掌控。" delay={0.25} className="block text-fg-3" />
            </>
          )}
        </h2>
        <p className="mt-4 max-w-[30em] text-14 leading-relaxed text-pretty text-fg-2">{description}</p>
        <p className="mt-8 text-12 text-fg-4">© {new Date().getFullYear()} Shion</p>
      </div>
    </section>
  );
}
