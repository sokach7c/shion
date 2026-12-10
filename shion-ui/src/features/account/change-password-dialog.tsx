import { KeyRoundIcon as KeyRound, LockIcon as Lock, LockKeyholeIcon as LockKeyhole } from '@hugeicons/core-free-icons';
import { useMutation } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useId, useRef, useState } from 'react';
import { changePasswordApi as changePassword } from '@/apis/profile';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { IconInput } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth';

type Field = 'current' | 'password' | 'confirm';

function ChangePasswordForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const forget = useAuthStore((state) => state.forget);
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);

  const save = useMutation({
    mutationFn: () => changePassword(current, password),
    meta: { inlineError: true },
    // The server ends every session of this account, this one included.
    onSuccess: () => forget('password-changed'),
  });

  const errors: Partial<Record<Field, string>> = {};
  if (!current) errors.current = '请输入当前密码。';
  if (password.length < 8 || password.length > 256) errors.password = '新密码长度需为 8–256 位。';
  else if (confirm !== password) errors.confirm = '两次输入的密码不一致。';
  const firstError = Object.values(errors)[0];
  const invalid = (f: Field) => (touched && errors[f] ? true : undefined);
  const errorText = (touched && firstError) || save.error?.message;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (firstError || save.isPending) return;
    save.mutate();
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      title="修改密码"
      description="保存后，此账号在所有设备上的登录都会失效，需要用新密码重新登录。"
      width={440}
      initialFocus={firstRef}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          formRef.current?.requestSubmit();
          return true;
        }
        return undefined;
      }}
      footer={
        <>
          <p
            role={errorText ? 'alert' : undefined}
            className={cn('mr-auto min-w-0 truncate text-12', errorText ? 'text-rose' : 'text-fg-3')}
            title={errorText || undefined}
          >
            {errorText}
          </p>
          <Button variant="ghost" disabled={save.isPending} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {save.isPending ? '保存中…' : '修改密码'}
            <Kbd variant="on-accent" className="ml-0.5">
              ⌘↵
            </Kbd>
          </Button>
        </>
      }
    >
      <form id={formId} ref={formRef} onSubmit={submit} noValidate className="pt-1 pb-5">
        <fieldset disabled={save.isPending} className="flex flex-col gap-2">
          <IconInput
            ref={firstRef}
            icon={LockKeyhole}
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            placeholder="当前密码"
            aria-label="当前密码"
            aria-invalid={invalid('current')}
            autoComplete="current-password"
            maxLength={256}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <IconInput
              icon={Lock}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="新密码，至少 8 位"
              aria-label="新密码"
              aria-invalid={invalid('password')}
              autoComplete="new-password"
              maxLength={256}
            />
            <IconInput
              icon={KeyRound}
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="再次输入新密码"
              aria-label="确认新密码"
              aria-invalid={invalid('confirm')}
              autoComplete="new-password"
              maxLength={256}
            />
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}

/** Lets the signed-in account change its own password. */
export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  // A fresh form for every opening; the closing one stays mounted while it animates out.
  const [seq, setSeq] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSeq((n) => n + 1);
  }
  return <ChangePasswordForm key={seq} open={open} onClose={onClose} />;
}
