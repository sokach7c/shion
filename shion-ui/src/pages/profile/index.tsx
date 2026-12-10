import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { updateProfileApi as updateProfile } from '@/apis/profile';
import { AvatarPicker } from '@/components/form/avatar-picker';
import { Row, SettingsCard } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { ChangePasswordDialog } from '@/features/account/change-password-dialog';
import { useAuthStore } from '@/stores/auth';

export default function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-20 font-medium text-fg">个人资料</h1>
          <p className="mt-1 text-13 text-fg-3">管理个人资料与登录安全。</p>
        </div>
        <Button onClick={() => setOpen(true)}>修改密码</Button>
      </div>
      <ProfileContent key={user?.id} />
      <ChangePasswordDialog open={open} onClose={() => setOpen(false)} />
    </section>
  );
}

function ProfileContent() {
  const user = useAuthStore((s) => s.user);
  const [nickname, setNickname] = useState(user?.nickname ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [avatar, setAvatar] = useState(user?.avatar ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => updateProfile({ nickname, email, phone, avatar }),
    onSuccess: async () => {
      await useAuthStore.getState().refreshSession();
      toast.success('资料已保存');
    },
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-card border border-line bg-surface p-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !save.isPending) save.mutate();
      }}
    >
      <SettingsCard title="账号资料">
        <Row label="头像">
          <AvatarPicker
            value={avatar}
            name={nickname || user?.username || ''}
            onChange={setAvatar}
            onError={setError}
            onBusyChange={setBusy}
          />
        </Row>
        <Row label="用户名">{user?.username}</Row>
        <Row label="UUID">
          <span className="text-12 break-all">{user?.uuid}</span>
        </Row>
        {[
          { label: '昵称', value: nickname, set: setNickname, max: 32 },
          { label: '邮箱', value: email, set: setEmail, max: 254 },
          { label: '电话', value: phone, set: setPhone, max: 32 },
        ].map((field) => (
          <Row key={field.label} label={field.label}>
            <Input
              aria-label={field.label}
              value={field.value}
              maxLength={field.max}
              onChange={(e) => field.set(e.target.value)}
            />
          </Row>
        ))}
      </SettingsCard>
      <p role="alert" className="text-13 text-rose">
        {error || save.error?.message}
      </p>
      <Button type="submit" variant="primary" disabled={busy || save.isPending}>
        保存资料
      </Button>
    </form>
  );
}
