/** Shared placement defaults for anchored popups (menus, popovers, tooltips). */
export type Side = 'top' | 'bottom';
export type Align = 'start' | 'end' | 'center';

/** Distance between the anchor and the panel. */
export const floatingGap = 6;
/** Minimum distance kept from the viewport edges. */
export const floatingPadding = 8;
/** Flip to the opposite side when there is no room; slide along the edge otherwise. */
export const floatingCollision = { side: 'flip', align: 'shift', fallbackAxisSide: 'none' } as const;
