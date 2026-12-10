import { toast } from '@/components/ui/toast';

/** HTTP 页面无法使用 Clipboard API，通过用户点击时的文本选择完成复制。 */
function copyWithSelection(text: string): boolean {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = window.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
    : [];
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.tabIndex = -1;
  input.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;pointer-events:none';
  // 留在当前弹窗内，避免焦点锁阻止选中临时文本。
  const container = active?.closest('[role="dialog"], [role="alertdialog"], dialog') ?? document.body;
  try {
    container.appendChild(input);
    input.focus({ preventScroll: true });
    input.select();
    input.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } finally {
    input.remove();
    active?.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

export async function copyRaw(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 浏览器拒绝异步剪贴板时，继续尝试用户触发的选择复制。
    }
  }
  try {
    return copyWithSelection(text);
  } catch {
    return false;
  }
}

export async function copyText(text: string, label: string): Promise<boolean> {
  if (await copyRaw(text)) {
    toast.success(`已复制${label}`);
    return true;
  }
  toast.error('复制失败，请手动选择复制');
  return false;
}
