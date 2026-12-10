import { Maximize02Icon as Maximize2, Minimize02Icon as Minimize2 } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { IconButton } from '@/components/ui/button';
import { DialogClose, DialogOverlay, DialogTitle, dialogSurfaceClass } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const EditorSurface = lazy(() => import('./codemirror-editor'));
const editorFallback = (
  <div role="status" className="p-3 text-12 text-fg-3">
    正在加载编辑器…
  </div>
);

type CodeEditorLanguage = 'yaml' | 'json' | 'plaintext';

export type CodeEditorProps = {
  value: string;
  onChange?: (value: string) => void;
  language?: CodeEditorLanguage;
  readOnly?: boolean;
  height?: number | string;
  className?: string;
  ariaLabel: string;
  placeholder?: string;
  /** Show a fullscreen button that keeps editing the same value in a large dialog. */
  allowFullscreen?: boolean;
  /** Fullscreen title; defaults to `ariaLabel`. */
  fullscreenTitle?: ReactNode;
  /** Extra actions in the fullscreen title bar. */
  fullscreenActions?: ReactNode;
};

const languageLabel: Record<CodeEditorLanguage, string> = { yaml: 'YAML', json: 'JSON', plaintext: 'Text' };

/** Controlled code editor (YAML / text) with optional fullscreen editing. */
export function CodeEditor({
  height = 400,
  className,
  allowFullscreen,
  fullscreenTitle,
  fullscreenActions,
  ...props
}: CodeEditorProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const lines = props.value ? props.value.split('\n').length : 0;
  const language = props.language ?? 'yaml';

  return (
    <div
      data-code-editor
      className={cn(
        'group/editor relative overflow-hidden rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line)]',
        className,
      )}
      style={{ height }}
    >
      {/* The inline editor unmounts while fullscreen so two instances never write at once. */}
      {!fullscreen && (
        <Suspense fallback={editorFallback}>
          <EditorSurface {...props} />
        </Suspense>
      )}
      {allowFullscreen && (
        <>
          <IconButton
            label="全屏编辑"
            title="全屏编辑"
            onClick={() => setFullscreen(true)}
            className="absolute top-2 right-4 z-10 bg-overlay/90 opacity-70 shadow-control backdrop-blur transition-opacity group-hover/editor:opacity-100 focus-visible:opacity-100"
          >
            <HugeiconsIcon aria-hidden="true" icon={Maximize2} strokeWidth={1.5} />
          </IconButton>
          <DialogOverlay
            open={fullscreen}
            onClose={() => setFullscreen(false)}
            className={dialogSurfaceClass}
            style={{ width: 'calc(100vw - 24px)', height: 'calc(100dvh - 24px)', maxWidth: 'none', maxHeight: 'none' }}
          >
            <div className="flex h-11 shrink-0 items-center gap-3 px-4 shadow-[inset_0_-1px_0_var(--line-subtle)]">
              <DialogTitle className="min-w-0 truncate text-13 font-medium text-fg">
                {fullscreenTitle ?? props.ariaLabel}
              </DialogTitle>
              <span className="shrink-0 font-mono text-11 text-fg-3 uppercase">
                {languageLabel[language]} · {lines} 行
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {fullscreenActions}
                <DialogClose
                  aria-label="退出全屏"
                  title="退出全屏（Esc）"
                  className="inline-flex size-7 items-center justify-center rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Minimize2} className="size-3.5" strokeWidth={1.75} />
                </DialogClose>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              {fullscreen && (
                <Suspense fallback={editorFallback}>
                  <EditorSurface {...props} />
                </Suspense>
              )}
            </div>
          </DialogOverlay>
        </>
      )}
    </div>
  );
}
