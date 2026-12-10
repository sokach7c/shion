import { createCn } from 'cn/config';

export type { ClassValue } from 'cn';

/**
 * Class merger aware of the project's design tokens (`@theme` in styles/index.css).
 *
 * Without these, numeric font sizes such as `text-13` are read as text colors, so
 * `cn('text-on-accent', 'text-13')` silently drops the color and filled buttons
 * inherit the body foreground (white in dark mode).
 */
export const cn = createCn({
  extend: {
    theme: {
      text: ['10', '11', '12', '13', '14', '16', '20', '28'],
      radius: ['xs', 'pill', 'control', 'card', 'panel'],
      shadow: ['panel', 'control', 'popover', 'modal', 'toast'],
    },
  },
});
