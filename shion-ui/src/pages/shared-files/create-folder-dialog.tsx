import { FolderAddIcon as FolderAdd } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type FormEvent, useState } from 'react';
import { FormField } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useOpenSession } from '@/hooks/use-dialog-content';
import { normalizePathInput, validateSharedPath } from '@/pages/shared-files/tree';

function CreateFolderForm({
  initialParent,
  onCreate,
  onClose,
}: {
  initialParent: string;
  onCreate: (folderPath: string) => void;
  onClose: () => void;
}) {
  const parent = normalizePathInput(initialParent);
  const [value, setValue] = useState(parent ? `${parent}/` : '');
  const [touched, setTouched] = useState(false);
  const error = validateSharedPath(value, { folder: true });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (error) return;
    onCreate(normalizePathInput(value));
    onClose();
  }

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <HugeiconsIcon icon={FolderAdd} aria-hidden="true" className="size-4 text-amber" strokeWidth={1.75} />
          新建目录
        </DialogTitle>
        <DialogDescription>
          支持多级路径（如 <code className="font-mono">rules/clash</code>），向目录中新建或上传文件后即持久化。
        </DialogDescription>
      </DialogHeader>
      <div className="py-4">
        <FormField label="目录路径" htmlFor="shared-folder-path" error={touched ? (error ?? undefined) : undefined}>
          <Input
            id="shared-folder-path"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="例如：rules/clash"
            spellCheck={false}
            autoFocus
            className="font-mono text-12"
          />
        </FormField>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={Boolean(error)}>
          创建目录
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreateFolderDialog({
  open,
  initialParent,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  initialParent: string;
  onOpenChange: (open: boolean) => void;
  onCreate: (folderPath: string) => void;
}) {
  const session = useOpenSession(open);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {session > 0 && (
          <CreateFolderForm
            key={session}
            initialParent={initialParent}
            onCreate={onCreate}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </DialogRoot>
  );
}
