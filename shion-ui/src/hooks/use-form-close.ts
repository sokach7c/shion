import { useRef, useState } from 'react';
import { confirmDialog, useConfirmationStore } from '@/stores/confirmation';

/** Compare the editable values against the snapshot from this form session. */
export function useFormClose(values: unknown, saving: boolean, close: () => void) {
  const [initial] = useState(() => JSON.stringify(values));
  const confirmingRef = useRef(false);
  return async () => {
    if (saving || confirmingRef.current || useConfirmationStore.getState().active !== null) return;
    if (JSON.stringify(values) !== initial) {
      confirmingRef.current = true;
      try {
        const discard = await confirmDialog({
          title: '放弃未保存的修改？',
          description: '关闭后将丢失本次编辑。',
          confirmText: '放弃修改',
          cancelText: '继续编辑',
          variant: 'destructive',
        });
        if (!discard) return;
      } finally {
        confirmingRef.current = false;
      }
    }
    close();
  };
}
