import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useRef } from 'react';
import { ConfirmMark } from '@/components/feedback/confirm-popover';
import { Button } from '@/components/ui/button';
import { dialogSurfaceClass } from '@/components/ui/dialog';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { useConfirmationStore } from '@/stores/confirmation';

/**
 * Renders the pending `confirmDialog` request; mounted once at the app root. Used for actions started
 * from menus or the page itself; buttons inside a dialog or drawer use `ConfirmPopover` instead so
 * confirmations never stack a second modal.
 */
export function ConfirmDialogHost() {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const active = useConfirmationStore((state) => state.active);
  // 关闭时继续显示刚处理的请求：确认后请求立即清空，若内容与 key 跟着变化，弹窗会被重新挂载并
  // 再播一次入场动画，在退场过程中闪出一个空白框。
  const shown = useRetained(active);
  const settle = (ok: boolean) => {
    if (active) useConfirmationStore.getState().settle(active.id, ok);
  };
  const variant = shown?.variant ?? 'default';
  return (
    <AlertDialog.Root open={active !== null} onOpenChange={(open) => !open && settle(false)}>
      <AlertDialog.Portal>
        {/* 与 DialogContent 相同的退场淡出，关闭时遮罩与弹窗一起渐隐，不会骤然消失 */}
        <AlertDialog.Backdrop className="fixed inset-0 z-[80] fade-in bg-[var(--scrim)] transition-opacity duration-150 data-ending-style:opacity-0" />
        <AlertDialog.Popup
          initialFocus={variant === 'destructive' ? cancelRef : confirmRef}
          key={shown?.id}
          className={cn(dialogSurfaceClass, 'z-[80]')}
          style={{ width: 400 }}
        >
          <div className="flex items-start gap-3.5 px-5 pt-5 pb-4">
            <ConfirmMark variant={variant} />
            <div className="min-w-0 flex-1 pt-0.5">
              <AlertDialog.Title className="text-14 font-medium text-pretty text-fg">{shown?.title}</AlertDialog.Title>
              {shown?.description && (
                <AlertDialog.Description className="mt-1 text-13 leading-5 text-pretty whitespace-pre-wrap text-fg-3">
                  {shown.description}
                </AlertDialog.Description>
              )}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 pb-4">
            <Button ref={cancelRef} variant="ghost" autoFocus={variant === 'destructive'} onClick={() => settle(false)}>
              {shown?.cancelText ?? '取消'}
            </Button>
            <Button
              ref={confirmRef}
              variant={variant === 'destructive' ? 'danger' : 'primary'}
              autoFocus={variant !== 'destructive'}
              onClick={() => settle(true)}
            >
              {shown?.confirmText ?? '确定'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
