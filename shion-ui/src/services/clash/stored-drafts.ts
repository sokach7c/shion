/**
 * Clash 编辑器草稿的存储键与会话级清理。草稿读写在编辑器页面内；登录状态变化时由鉴权 store 调用这里的清理，
 * 因此放在 services 层，避免 stores 依赖页面模块。
 */
const PREFIX = 'shion:clash:draft:';

export const draftKey = (userId: string, id: string | null) =>
  `${PREFIX}v2:${encodeURIComponent(userId)}:${id ?? 'new'}`;

function clearStorageDrafts(name: 'sessionStorage' | 'localStorage') {
  try {
    const storage = window[name];
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX)) storage.removeItem(key);
    }
  } catch {
    /* Storage may be disabled. */
  }
}

/** Remove legacy credentials immediately when the app starts, preserving current-tab drafts. */
export const clearLegacyStoredDrafts = () => clearStorageDrafts('localStorage');

/** Remove credentials from every account and both generations of storage. */
export function clearAllStoredDrafts() {
  clearStorageDrafts('sessionStorage');
  clearLegacyStoredDrafts();
}
