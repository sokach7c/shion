/** Data-color tints shared by tags, status dots, meters and badges. */
export type Tint = 'teal' | 'amber' | 'lime' | 'violet' | 'rose' | 'sky' | 'orange';

export const tintClasses: Record<Tint, { soft: string; text: string; fill: string; ring: string }> = {
  teal: { soft: 'bg-teal/15', text: 'text-teal', fill: 'bg-teal', ring: 'ring-teal/30' },
  amber: { soft: 'bg-amber/15', text: 'text-amber', fill: 'bg-amber', ring: 'ring-amber/30' },
  lime: { soft: 'bg-lime/15', text: 'text-lime', fill: 'bg-lime', ring: 'ring-lime/30' },
  violet: { soft: 'bg-violet/15', text: 'text-violet', fill: 'bg-violet', ring: 'ring-violet/30' },
  rose: { soft: 'bg-rose/15', text: 'text-rose', fill: 'bg-rose', ring: 'ring-rose/30' },
  sky: { soft: 'bg-sky/15', text: 'text-sky', fill: 'bg-sky', ring: 'ring-sky/30' },
  orange: { soft: 'bg-accent-soft', text: 'text-accent-text', fill: 'bg-accent', ring: 'ring-accent/30' },
};

export const hashTints: Tint[] = ['teal', 'violet', 'amber', 'sky', 'lime', 'rose', 'orange'];

/** 预设颜色：与 Crew 页面成员色一致（`--data-*` 数据色，随明暗主题切换）。 */
export const presetColors = [
  { value: 'teal', label: '青绿' },
  { value: 'amber', label: '琥珀' },
  { value: 'violet', label: '紫罗兰' },
  { value: 'lime', label: '青柠' },
  { value: 'rose', label: '玫红' },
  { value: 'sky', label: '天蓝' },
] as const;

export type PresetColor = (typeof presetColors)[number]['value'];

/** 预设颜色对应的 CSS 颜色值，可用于 `style`、SVG 描边或 `color-mix`。 */
export const presetColorVar = (color: PresetColor) => `var(--data-${color})`;
