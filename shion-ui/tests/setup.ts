import { beforeEach, vi } from 'vitest';

class MemoryStorage implements Storage {
  private entries = new Map<string, string>();
  get length() {
    return this.entries.size;
  }
  clear() {
    this.entries.clear();
  }
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  key(index: number) {
    return [...this.entries.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
  setItem(key: string, value: string) {
    this.entries.set(key, String(value));
  }
}
const localStorage = new MemoryStorage();
const sessionStorage = new MemoryStorage();
vi.stubGlobal('localStorage', localStorage);
vi.stubGlobal('sessionStorage', sessionStorage);
vi.stubGlobal(
  'window',
  Object.assign(new EventTarget(), {
    location: { pathname: '/', origin: 'http://localhost' },
    localStorage,
    sessionStorage,
  }),
);
vi.mock('@/components/ui/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
