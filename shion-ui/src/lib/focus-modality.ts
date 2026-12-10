const quietKeys = new Set(['Escape', 'Enter']);
const navigationKeys = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * 键盘焦点框只在 Tab / 方向键导航时显示：Esc、Enter 或指针操作后在 <html> 标记
 * data-focus-quiet，由全局样式与 focus-visible 变体隐藏焦点框；焦点位置本身不变。
 */
export function installFocusModality(root: HTMLElement = document.documentElement) {
  const quiet = (value: boolean) => {
    if (value) root.dataset.focusQuiet = '';
    else delete root.dataset.focusQuiet;
  };
  window.addEventListener(
    'keydown',
    (event) => {
      if (quietKeys.has(event.key)) quiet(true);
      else if (navigationKeys.has(event.key)) quiet(false);
    },
    true,
  );
  window.addEventListener('pointerdown', () => quiet(true), true);
}
