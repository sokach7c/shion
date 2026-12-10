import { useState } from 'react';

/*
 * 弹窗 / 抽屉关闭时，Base UI 会在退场过程中继续渲染弹层（至少一帧，抽屉滑出 200ms）。如果内容随
 * `open` 一起清空（`{target && <Form />}`、`{open && <Form />}`、标题读 `target?.name`），退场时就会
 * 闪出一个空白或缩小的框。这两个 hook 让内容停留到弹层真正卸载。
 */

/**
 * 最近一次的非空值：`value` 为 null / undefined（弹窗关闭）时返回上一次的值。
 * 用法：`open={target !== null}`，内容读 `useRetained(target)`。
 */
export function useRetained<T>(value: T | null | undefined): T | null {
  const [kept, setKept] = useState<T | null>(value ?? null);
  // 渲染期更新：只在内容真正变化时写入。按值递归比较纯对象/数组，调用方即使传入派生嵌套对象也不会死循环。
  if (value != null && !sameValue(value, kept)) setKept(value);
  return value ?? kept;
}

function sameValue(a: unknown, b: unknown, seen?: WeakMap<object, object>): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  const visited = seen ?? new WeakMap<object, object>();
  if (visited.get(a) === b) return true;
  visited.set(a, b);
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index], visited))
    );
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return (
    keysA.length === keysB.length &&
    keysA.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], visited),
    )
  );
}

/**
 * 打开次数（从未打开为 0）。替代 `{open && <Form />}`：写成
 * `{session > 0 && <Form key={session} />}`，关闭时表单留在原处随弹层退场，下次打开换新 key 重新开始。
 */
export function useOpenSession(open: boolean): number {
  const [state, setState] = useState({ open, count: open ? 1 : 0 });
  if (state.open !== open) setState({ open, count: open ? state.count + 1 : state.count });
  return state.count;
}
