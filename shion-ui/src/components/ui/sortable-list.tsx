import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  type Modifier,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVerticalIcon as GripVertical } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ComponentProps, createContext, type ReactNode, useContext } from 'react';
import { cn } from '@/lib/utils';

/**
 * 拖拽排序列表（@dnd-kit）：指针拖动手柄，或聚焦手柄后按空格拾起、方向键移动、空格放下。
 * 仅沿纵轴移动；disabled 时（如筛选中）隐藏手柄并停用拖拽；canDrag 返回 false 的项固定不动，也不作为放置目标。
 */

type HandleContext = {
  attributes: ComponentProps<'button'>;
  listeners: ComponentProps<'button'> | undefined;
  disabled: boolean;
  label: string;
};

const SortableHandleContext = createContext<HandleContext | null>(null);

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

export function SortableList<T extends { id: string }>({
  items,
  onReorder,
  getLabel,
  disabled = false,
  canDrag,
  label,
  className,
  children,
}: {
  items: T[];
  onReorder: (next: T[], moved: { item: T; from: number; to: number }) => void;
  getLabel: (item: T) => string;
  disabled?: boolean;
  canDrag?: (item: T) => boolean;
  label: string;
  className?: string;
  children: (item: T, index: number) => ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const nameOf = (id: string | number) => {
    const item = items.find((entry) => entry.id === id);
    return item ? getLabel(item) : String(id);
  };
  const position = (id: string | number) => items.findIndex((entry) => entry.id === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `已拾起 ${nameOf(active.id)}，当前第 ${position(active.id)} 位，共 ${items.length} 项。`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} 移到第 ${position(over.id)} 位。` : `${nameOf(active.id)} 不在列表内。`,
    onDragEnd: ({ active, over }) =>
      over ? `${nameOf(active.id)} 已放到第 ${position(over.id)} 位。` : `已放下 ${nameOf(active.id)}。`,
    onDragCancel: ({ active }) => `已取消，${nameOf(active.id)} 回到原位。`,
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((entry) => entry.id === active.id);
    const to = items.findIndex((entry) => entry.id === over.id);
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(items, from, to), { item: items[from], from, to });
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[verticalOnly]}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: '按空格拾起，方向键移动，再按空格放下，Esc 取消。' },
      }}
    >
      <SortableContext
        items={(canDrag ? items.filter(canDrag) : items).map((item) => item.id)}
        strategy={verticalListSortingStrategy}
        disabled={disabled}
      >
        <ol aria-label={label} className={className}>
          {items.map((item, index) => (
            <SortableItem
              key={item.id}
              id={item.id}
              label={getLabel(item)}
              disabled={disabled || (canDrag ? !canDrag(item) : false)}
            >
              {children(item, index)}
            </SortableItem>
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function SortableItem({
  id,
  label,
  disabled,
  children,
}: {
  id: string;
  label: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      className={cn('relative', isDragging && 'z-10 shadow-popover')}
    >
      <SortableHandleContext.Provider
        value={{
          attributes: attributes as ComponentProps<'button'>,
          listeners: listeners as ComponentProps<'button'> | undefined,
          disabled,
          label,
        }}
      >
        {children}
      </SortableHandleContext.Provider>
    </li>
  );
}

/** 拖拽手柄：放在行内任意位置；列表停用拖拽时渲染占位，保持对齐。 */
export function DragHandle({ className }: { className?: string }) {
  const context = useContext(SortableHandleContext);
  if (!context || context.disabled) return <span aria-hidden className={cn('w-5 shrink-0', className)} />;
  return (
    <button
      type="button"
      {...context.attributes}
      {...context.listeners}
      aria-label={`拖动排序 ${context.label}`}
      className={cn(
        'relative z-10 flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-xs text-fg-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)] active:cursor-grabbing',
        className,
      )}
    >
      <HugeiconsIcon icon={GripVertical} className="size-3.5" aria-hidden />
    </button>
  );
}
