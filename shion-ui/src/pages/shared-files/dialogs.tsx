import {
  FileAddIcon as FileAdd,
  FolderAddIcon as FolderAdd,
  SparklesIcon as Sparkles,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type FormEvent, useRef, useState } from 'react';
import type { SharedFileCreate, SharedFileFormat } from '@/apis/shared-files';
import { FormField, SelectMenu } from '@/components/form/controls';
import { SwitchField } from '@/components/form/option-fields';
import { Button, IconButton } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { useOpenSession } from '@/hooks/use-dialog-content';
import {
  basenameOf,
  inferFormatFromPath,
  normalizePathInput,
  randomizeFilePath,
  readLocalTextFile,
  validateSharedPath,
} from '@/pages/shared-files/tree';
import { errorMessage } from '@/utils/errors';

const FORMAT_OPTIONS: { value: SharedFileFormat; label: string }[] = [
  { value: 'yaml', label: 'YAML' },
  { value: 'json', label: 'JSON' },
  { value: 'plaintext', label: '纯文本' },
];

function CreateFileForm({
  initialFolder,
  submitting,
  onSubmit,
  onClose,
}: {
  initialFolder: string;
  submitting: boolean;
  onSubmit: (payload: SharedFileCreate) => Promise<void>;
  onClose: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prefix = normalizePathInput(initialFolder);
  const [path, setPath] = useState(prefix ? `${prefix}/` : '');
  const [name, setName] = useState('');
  const [format, setFormat] = useState<SharedFileFormat>('yaml');
  const [formatTouched, setFormatTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [touched, setTouched] = useState(false);

  const normalized = normalizePathInput(path);
  const pathError = validateSharedPath(path);

  async function handlePickLocal(selected: File | undefined) {
    if (!selected) return;
    try {
      const loaded = await readLocalTextFile(selected);
      const nextPath = prefix ? `${prefix}/${loaded.filename}` : loaded.filename;
      setPath(nextPath);
      if (!name.trim()) setName(loaded.filename);
      setFormat(loaded.format);
      setFormatTouched(true);
      setContent(loaded.content);
      toast.info(`已读取「${selected.name}」`);
    } catch (error) {
      toast.error(errorMessage(error, '读取文件失败'));
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (pathError || submitting) return;
    await onSubmit({
      path: normalized,
      name: name.trim() || basenameOf(normalized),
      format,
      description: description.trim(),
      content,
      enabled,
    });
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)}>
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          void handlePickLocal(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <HugeiconsIcon icon={FileAdd} aria-hidden="true" className="size-4 text-accent-text" strokeWidth={1.75} />
          新建共享配置文件
        </DialogTitle>
        <DialogDescription>
          支持多级目录路径（如 <code className="font-mono">rules/ai.list</code>），创建后通过订阅域名{' '}
          <code className="font-mono">/f/路径</code> 提供 HTTP 文本访问。
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-3.5 py-4">
        <FormField
          label="访问路径"
          htmlFor="shared-file-path"
          error={touched ? (pathError ?? undefined) : undefined}
          description="使用 / 分隔多级目录，例如 clash/base.yaml；点击右侧按钮可生成随机路径。"
        >
          <div className="flex items-center gap-1.5">
            <Input
              id="shared-file-path"
              value={path}
              onChange={(e) => {
                const next = e.target.value;
                setPath(next);
                if (!formatTouched) setFormat(inferFormatFromPath(next));
              }}
              placeholder="例如：rules/clash.yaml"
              spellCheck={false}
              autoFocus
              disabled={submitting}
              className="flex-1 font-mono text-12"
            />
            <IconButton
              label="随机生成路径"
              title="随机生成路径段"
              disabled={submitting}
              onClick={() => {
                const next = randomizeFilePath(
                  path,
                  format === 'yaml' ? '.yaml' : format === 'json' ? '.json' : '.txt',
                );
                setPath(next);
              }}
            >
              <HugeiconsIcon icon={Sparkles} aria-hidden="true" className="size-4 text-fg-3" strokeWidth={1.75} />
            </IconButton>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => fileInputRef.current?.click()}
            >
              <HugeiconsIcon icon={Upload} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              读入文件
            </Button>
          </div>
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_132px]">
          <FormField label="显示名称（可选）" htmlFor="shared-file-name">
            <Input
              id="shared-file-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={normalized ? basenameOf(normalized) : '默认与文件名相同'}
              maxLength={120}
              disabled={submitting}
            />
          </FormField>
          <FormField label="高亮格式" htmlFor="shared-file-format">
            <SelectMenu
              id="shared-file-format"
              value={format}
              onChange={(next) => {
                setFormat(next as SharedFileFormat);
                setFormatTouched(true);
              }}
              options={FORMAT_OPTIONS}
            />
          </FormField>
        </div>

        <FormField label="备注（可选）" htmlFor="shared-file-desc">
          <Input
            id="shared-file-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简短说明这份配置的用途"
            maxLength={255}
            disabled={submitting}
          />
        </FormField>

        <SwitchField
          label="创建后立即公开访问"
          description="关闭时文件处于隐藏状态，外部 HTTP 访问返回 404，可随时在目录树或编辑器中开启。"
          checked={enabled}
          disabled={submitting}
          onCheckedChange={setEnabled}
        />

        {content && (
          <p className="text-12 text-teal">
            已载入本地文件内容（{content.split('\n').length} 行），创建后可在编辑器继续编辑。
          </p>
        )}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          取消
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={Boolean(pathError) || submitting}
          aria-busy={submitting || undefined}
        >
          {submitting ? '创建中…' : '创建并编辑'}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreateFileDialog({
  open,
  initialFolder,
  submitting,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  initialFolder: string;
  submitting: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: SharedFileCreate) => Promise<void>;
}) {
  const session = useOpenSession(open);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {session > 0 && (
          <CreateFileForm
            key={session}
            initialFolder={initialFolder}
            submitting={submitting}
            onSubmit={onSubmit}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </DialogRoot>
  );
}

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

export function UnsavedSwitchDialog({
  open,
  onOpenChange,
  onDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDiscard: () => void;
}) {
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>当前文件有未保存的修改</DialogTitle>
          <DialogDescription>切换文件后未保存的编辑将会丢失，是否放弃当前修改？</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            继续编辑
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              onOpenChange(false);
              onDiscard();
            }}
          >
            放弃修改并切换
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogRoot>
  );
}
