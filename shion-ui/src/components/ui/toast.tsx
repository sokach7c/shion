import { Toast as BaseToast } from '@base-ui/react/toast';
import {
  AlertCircleIcon as CircleAlert,
  CircleCheckIcon as CircleCheck,
  InfoIcon as Info,
  LoaderCircleIcon as LoaderCircle,
  TriangleAlertIcon as TriangleAlert,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';

interface ToastSpec {
  title: ReactNode;
  /** Leading status icon; defaults to success. Ignored when `icon` is given. */
  tone?: Tone;
  description?: ReactNode;
  icon?: ReactNode;
  action?: {
    label: string;
    onClick: () => void;
  };
  duration?: number;
}
interface ToastData {
  icon?: ReactNode;
  action?: ToastSpec['action'];
}
const TOAST_LIMIT = 4;
const TOAST_TIMEOUT = 4200;

/** Shared manager so code outside React (stores, query callbacks) can raise toasts too. */
const manager = BaseToast.createToastManager<ToastData>();
export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <BaseToast.Provider toastManager={manager} limit={TOAST_LIMIT} timeout={TOAST_TIMEOUT}>
      {children}
      <BaseToast.Portal>
        <BaseToast.Viewport
          aria-label="通知"
          className="pointer-events-none fixed right-4 bottom-4 z-[90] flex w-[min(380px,calc(100vw-32px))] flex-col-reverse items-end gap-2 outline-none max-sm:right-1/2 max-sm:translate-x-1/2"
        >
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}
function ToastList() {
  const { toasts, close } = BaseToast.useToastManager<ToastData>();
  // Bottom-right above dialogs and drawers; the newest toast sits closest to the corner.
  return toasts.map((t) => (
    <BaseToast.Root
      key={t.id}
      toast={t}
      swipeDirection="right"
      className="pointer-events-auto flex w-full toast-in items-start gap-2.5 rounded-card bg-overlay py-2.5 pr-2 pl-3 shadow-toast transition-[opacity,transform] duration-150 data-ending-style:translate-x-3 data-ending-style:opacity-0 data-limited:hidden"
    >
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">{t.data?.icon ?? toneIcon.info}</span>
      <BaseToast.Content className="min-w-0 flex-1 py-px">
        <BaseToast.Title className="text-13 font-medium text-fg" />
        {t.description && <BaseToast.Description className="mt-0.5 text-12 text-fg-3" />}
      </BaseToast.Content>
      {t.data?.action && (
        <button
          type="button"
          className="-my-0.5 inline-flex h-6 shrink-0 pressable items-center rounded-pill px-2 text-12 font-medium text-fg hover:bg-hover"
          onClick={() => {
            t.data?.action?.onClick();
            close(t.id);
          }}
        >
          {t.data.action.label}
        </button>
      )}
      <BaseToast.Close
        aria-label="关闭通知"
        className="-my-0.5 inline-flex size-6 shrink-0 pressable items-center justify-center rounded-pill text-fg-3 hover:bg-hover hover:text-fg"
      >
        <HugeiconsIcon aria-hidden="true" icon={X} className="size-3.5" />
      </BaseToast.Close>
    </BaseToast.Root>
  ));
}
export function useToast() {
  const manager = BaseToast.useToastManager<ToastData>();
  const { add } = manager;
  const toast = (spec: ToastSpec) => {
    add({
      title: spec.title,
      description: spec.description,
      timeout: spec.duration ?? (spec.tone === 'error' ? 6000 : undefined),
      priority: spec.tone === 'error' ? 'high' : 'low',
      data: {
        icon: spec.icon ?? toneIcon[spec.tone ?? 'success'],
        action: spec.action,
      },
    });
  };
  return {
    toast,
  };
}
type Tone = 'success' | 'error' | 'warning' | 'info';
interface ToastOptions {
  /** Replaces the toast with this id (e.g. one returned by `toast.loading`) instead of adding a new one. */
  id?: string;
  description?: ReactNode;
  action?: ToastSpec['action'];
  duration?: number;
}
const toneIcon: Record<Tone, ReactNode> = {
  success: <HugeiconsIcon icon={CircleCheck} className="size-4 text-teal" strokeWidth={1.75} aria-hidden="true" />,
  error: <HugeiconsIcon icon={CircleAlert} className="size-4 text-rose" strokeWidth={1.75} aria-hidden="true" />,
  warning: <HugeiconsIcon icon={TriangleAlert} className="size-4 text-amber" strokeWidth={1.75} aria-hidden="true" />,
  info: <HugeiconsIcon icon={Info} className="size-4 text-sky" strokeWidth={1.75} aria-hidden="true" />,
};
function show(tone: Tone, title: ReactNode, options: ToastOptions = {}) {
  const toast = {
    title,
    description: options.description,
    // Errors stay a little longer so they can be read.
    timeout: options.duration ?? (tone === 'error' ? 6000 : TOAST_TIMEOUT),
    priority: tone === 'error' ? ('high' as const) : ('low' as const),
    data: {
      icon: toneIcon[tone],
      action: options.action,
    },
  };
  if (options.id) {
    manager.update(options.id, toast);
    return options.id;
  }
  return manager.add(toast);
}

/** Pending toast that stays until updated through `{ id }` or dismissed. */
function loading(title: ReactNode, options: Omit<ToastOptions, 'id' | 'duration'> = {}) {
  return manager.add({
    title,
    description: options.description,
    timeout: 0,
    data: {
      icon: (
        <HugeiconsIcon
          icon={LoaderCircle}
          className="size-4 animate-spin text-fg-3"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      ),
      action: options.action,
    },
  });
}

/**
 * Imperative toasts, usable anywhere (also outside components):
 * `toast.success('已保存')`, `toast.error(message, { description })`.
 */
export const toast = {
  success: (title: ReactNode, options?: ToastOptions) => show('success', title, options),
  error: (title: ReactNode, options?: ToastOptions) => show('error', title, options),
  warning: (title: ReactNode, options?: ToastOptions) => show('warning', title, options),
  info: (title: ReactNode, options?: ToastOptions) => show('info', title, options),
  loading,
  dismiss: (id: string) => manager.close(id),
};
