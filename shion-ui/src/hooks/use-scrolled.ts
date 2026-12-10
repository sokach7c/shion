import { type RefObject, useEffect, useState } from 'react';

/** Tracks whether a scroll container has been scrolled away from the top / left. */
export function useScrolled(ref: RefObject<HTMLElement | null>) {
  const [state, setState] = useState({ y: false, x: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = { y: el.scrollTop > 0, x: el.scrollLeft > 0 };
      setState((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    return () => el.removeEventListener('scroll', update);
  }, [ref]);
  return state;
}
