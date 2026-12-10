import { FileEditIcon as FileEdit, SparklesIcon as Sparkles } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type FormEvent, useState } from 'react';
import type { SharedFileFormat, SharedFileSummary, SharedFileUpdate } from '@/apis/shared-files';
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
import { useOpenSession, useRetained } from '@/hooks/use-dialog-content';
import {
  basenameOf,
  inferFormatFromPath,
  normalizePathInput,
  randomizeFilePath,
  validateSharedPath,
} from '@/pages/shared-files/tree';

const FORMAT_OPTIONS: { value: SharedFileFormat; label: string }[] = [
  { value: 'yaml', label: 'YAML' },
  { value: 'json', label: 'JSON' },
  { value: 'plaintext', label: '纯文本' },
];

function EditFileForm({
  file,
  submitting,
  onSubmit,
  onClose,
}: {
  file: SharedFileSummary;
  submitting: boolean;
  onSubmit: (patch: SharedFileUpdate) => Promise<void>;
  onClose: () => void;
}) {
  const [path, setPath] = useState(file.path);
  const [name, setName] = useState(file.name);
  const [format, setFormat] = useState<SharedFileFormat>(file.format);
  const [formatTouched, setFormatTouched] = useState(file.format !== inferFormatFromPath(file.path));
  const [description, setDescription] = useState(file.description);
  const [enabled, setEnabled] = useState(file.enabled);
  const [touched, setTouched] = useState(false);

  const normalized = normalizePathInput(path);
  const pathError = validateSharedPath(path);
  const trimmedName = name.trim();
  const trimmedDesc = description.trim();
  const dirty =
    normalized !== file.path ||
    trimmedName !== file.name ||
    format !== file.format ||
    trimmedDesc !== file.description ||
    enabled !== file.enabled;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (pathError || !dirty || submitting) return;
    const patch: SharedFileUpdate = {};
    if (normalized !== file.path) {
      patch.path = normalized;
      patch.format = format;
    }
    if (trimmedName !== file.name) patch.name = trimmedName || basenameOf(normalized);
    if (format !== file.format) patch.format = format;
    if (trimmedDesc !== file.description) patch.description = trimmedDesc;
    if (enabled !== file.enabled) patch.enabled = enabled;
    await onSubmit(patch);
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <HugeiconsIcon icon={FileEdit} aria-hidden="true" className="size-4 text-accent-text" strokeWidth={1.75} />
          编辑文件信息
        </DialogTitle>
        <DialogDescription>
          修改路径、显示名称、语法高亮格式、备注及公开状态；不会影响编辑器中的未保存正文。
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-3.5 py-4">
        <FormField
          label="访问路径"
          htmlFor="edit-shared-file-path"
          error={touched ? (pathError ?? undefined) : undefined}
          description="修改路径将同步改变 /f/ 外部访问地址，并自动移动文件到对应目录。"
        >
          <div className="flex items-center gap-1.5">
            <Input
              id="edit-shared-file-path"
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
              title="生成不可猜测的随机路径段（保留目录与扩展名）"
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
          </div>
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_132px]">
          <FormField label="显示名称（可选）" htmlFor="edit-shared-file-name">
            <Input
              id="edit-shared-file-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={normalized ? basenameOf(normalized) : '默认与文件名相同'}
              maxLength={120}
              disabled={submitting}
            />
          </FormField>
          <FormField label="高亮格式" htmlFor="edit-shared-file-format">
            <SelectMenu
              id="edit-shared-file-format"
              value={format}
              onChange={(next) => {
                setFormat(next as SharedFileFormat);
                setFormatTouched(true);
              }}
              options={FORMAT_OPTIONS}
            />
          </FormField>
        </div>

        <FormField label="备注（可选）" htmlFor="edit-shared-file-desc">
          <Input
            id="edit-shared-file-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简短说明这份配置的用途"
            maxLength={255}
            disabled={submitting}
          />
        </FormField>

        <SwitchField
          label="公开访问"
          description="关闭时文件处于隐藏状态，外部 HTTP 访问返回 404。"
          checked={enabled}
          disabled={submitting}
          onCheckedChange={setEnabled}
        />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          取消
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={!dirty || Boolean(pathError) || submitting}
          aria-busy={submitting || undefined}
        >
          {submitting ? '保存中…' : '保存更改'}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditFileDialog({
  file,
  submitting,
  onClose,
  onSubmit,
}: {
  file: SharedFileSummary | null;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (id: string, patch: SharedFileUpdate) => Promise<void>;
}) {
  const open = file !== null;
  const session = useOpenSession(open);
  const retained = useRetained(file);
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        {session > 0 && retained && (
          <EditFileForm
            key={`${retained.id}:${session}`}
            file={retained}
            submitting={submitting}
            onSubmit={(patch) => onSubmit(retained.id, patch)}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </DialogRoot>
  );
}
