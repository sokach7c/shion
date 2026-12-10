import { expect, it, vi } from 'vitest';
import { clearStoredDraft, readStoredDraft, writeStoredDraft } from '@/pages/clash/editor/state/draft-storage';
import { clearAllStoredDrafts } from '@/services/clash/stored-drafts';

const draft = { config: {}, nodes: [{ name: 'secret proxy', type: 'ss', password: 'credential' }] };
it('isolates drafts by user and subscription in session storage only', () => {
  expect(writeStoredDraft('alice', '1', draft, 'revision')).toBe(true);
  expect(readStoredDraft('bob', '1')).toBeNull();
  expect(readStoredDraft('alice', null)).toBeNull();
  expect(readStoredDraft('alice', '1')?.draft).toEqual(draft);
  expect(localStorage.length).toBe(0);
  clearStoredDraft('bob', '1');
  expect(readStoredDraft('alice', '1')).not.toBeNull();
  clearStoredDraft('alice', '1');
  expect(readStoredDraft('alice', '1')).toBeNull();
});
it('clears all users and legacy drafts without deleting unrelated preferences', () => {
  writeStoredDraft('alice', null, draft, null);
  writeStoredDraft('bob', '2', draft, null);
  localStorage.setItem('shion:clash:draft:v1:new', 'legacy credentials');
  localStorage.setItem('theme', 'dark');
  sessionStorage.setItem('unrelated', 'keep');
  clearAllStoredDrafts();
  expect(sessionStorage.length).toBe(1);
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem('theme')).toBe('dark');
});
it('ignores corrupt drafts and handles denied storage', () => {
  sessionStorage.setItem('shion:clash:draft:v2:alice:new', '{');
  expect(readStoredDraft('alice', null)).toBeNull();
  const spy = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  expect(writeStoredDraft('alice', null, draft, null)).toBe(false);
  spy.mockRestore();
});
