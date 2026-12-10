import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { useRetained } from '@/hooks/use-dialog-content';

/** 浏览器拒绝剪贴板写入时的统一手动复制弹窗。 */
export function ManualCopyDialog({
  open,
  onClose,
  value,
  title = '手动复制链接',
  description = '浏览器未允许自动复制，请手动复制下方地址。地址含访问凭据。',
  ariaLabel = '外链地址',
  rows = 4,
  retainContent = true,
}: {
  open: boolean;
  onClose: () => void;
  value: string;
  title?: string;
  description?: string;
  ariaLabel?: string;
  rows?: number;
  retainContent?: boolean;
}) {
  const retained = useRetained(open && value ? value : null);
  const shown = retainContent ? (retained ?? '') : open ? value : '';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={520}
      title={title}
      description={description}
      bodyClassName="pb-4"
      footer={
        <Button className="ml-auto" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <Textarea
        aria-label={ariaLabel}
        value={shown}
        readOnly
        rows={rows}
        className="font-mono text-12"
        onFocus={(event) => event.currentTarget.select()}
      />
    </Dialog>
  );
}
