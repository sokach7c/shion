import { BotIcon as Bot, UserIcon as UserGlyph } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { listUsersApi as listUsers } from '@/apis/users';
import { UserAvatar } from '@/components/display/user-avatar';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';

/**
 * 操作人头像索引：复用用户管理的 `['users']` 查询（5 分钟内不重复请求），按账号 ID 取已上传头像。
 * 审计与客户端事件只保存操作人 ID 与用户名快照，头像以当前账号资料为准；读取失败时全部退回默认头像。
 */
export function useActorAvatars() {
  const users = useQuery({
    queryKey: queryKeys.users,
    queryFn: ({ signal }) => listUsers(signal),
    staleTime: 5 * 60_000,
  });
  const avatars = new Map<string, string>();
  for (const user of users.data ?? []) if (user.avatar) avatars.set(user.id, user.avatar);
  return avatars;
}

/**
 * 操作人头像：账号已上传头像时显示头像；其他账号使用默认人像，系统任务（无操作人）使用机器人图标。
 */
export function ActorAvatar({
  actorId,
  name,
  avatars,
  size = 18,
  className,
}: {
  actorId: string | null;
  name: string;
  avatars: Map<string, string>;
  size?: number;
  className?: string;
}) {
  const src = actorId ? avatars.get(actorId) : undefined;
  if (src) return <UserAvatar name={name} src={src} size={size} className={className} />;
  return (
    <span
      role="img"
      aria-label={actorId ? `${name} 的默认头像` : '系统'}
      className={cn(
        'grid shrink-0 place-items-center rounded-full bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <HugeiconsIcon
        icon={actorId ? UserGlyph : Bot}
        style={{ width: Math.round(size * 0.62), height: Math.round(size * 0.62) }}
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </span>
  );
}
