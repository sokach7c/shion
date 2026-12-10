import type { SharedFileFormat, SharedFileSummary } from '@/apis/shared-files';

export const MAX_SHARED_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PATH_DEPTH = 8;
export const MAX_PATH_LENGTH = 255;

const SEGMENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
const RANDOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const collator = new Intl.Collator('zh-CN', { numeric: true });

export type VisibilityFilter = 'all' | 'public' | 'hidden';

export type TreeFolderNode = {
  kind: 'folder';
  /** 规范化的目录路径，如 `rules` 或 `rules/clash`。 */
  path: string;
  name: string;
  depth: number;
  virtual: boolean;
  totalCount: number;
  enabledCount: number;
  hiddenCount: number;
  children: TreeNode[];
};

export type TreeFileNode = {
  kind: 'file';
  path: string;
  name: string;
  depth: number;
  file: SharedFileSummary;
};

export type TreeNode = TreeFolderNode | TreeFileNode;

export function inferFormatFromPath(path: string): SharedFileFormat {
  const lower = path.trim().toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json')) return 'json';
  return 'plaintext';
}

export function basenameOf(path: string): string {
  const normalized = normalizePathInput(path);
  const index = normalized.lastIndexOf('/');
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function dirnameOf(path: string): string {
  const normalized = normalizePathInput(path);
  const index = normalized.lastIndexOf('/');
  return index >= 0 ? normalized.slice(0, index) : '';
}

export function ancestorFolders(path: string): string[] {
  const parts = normalizePathInput(path).split('/').filter(Boolean);
  const result: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    result.push(parts.slice(0, i + 1).join('/'));
  }
  return result;
}

export function normalizePathInput(raw: string): string {
  return raw
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');
}

export function validateSharedPath(raw: string, { folder = false }: { folder?: boolean } = {}): string | null {
  const normalized = normalizePathInput(raw);
  if (!normalized) return folder ? '请输入目录路径' : '请输入访问路径';
  if (normalized.length > MAX_PATH_LENGTH) return `路径不能超过 ${MAX_PATH_LENGTH} 个字符`;
  if (/[?#%]/.test(normalized) || [...normalized].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
    return '路径不能包含 ?、#、% 或控制字符';
  }
  const segments = normalized.split('/');
  if (segments.some((part) => !part)) return '路径不能包含连续斜杠';
  const maxDepth = folder ? MAX_PATH_DEPTH - 1 : MAX_PATH_DEPTH;
  if (segments.length > maxDepth) return folder ? `目录最多支持 ${maxDepth} 级` : `路径最多支持 ${maxDepth} 级目录`;
  for (const part of segments) {
    if (part === '.' || part === '..' || part.startsWith('.')) return '路径段不能以点开头或包含 . / ..';
    if (!SEGMENT_RE.test(part)) return '每级名称仅支持字母、数字、点、下划线和连字符（最多 64 字符）';
  }
  return null;
}

/** 生成 12 位随机文件名段，保留父目录与原扩展名（无扩展名时保留无后缀或使用默认后缀）。 */
export function randomizeFilePath(currentPath: string, fallbackExt = '.txt'): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let token = '';
  for (const byte of bytes) token += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length];

  const normalized = normalizePathInput(currentPath);
  const dir = dirnameOf(normalized);
  const base = basenameOf(normalized);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && dot < base.length - 1 ? base.slice(dot) : normalized ? '' : fallbackExt;
  const filename = `${token}${ext}`;
  return dir ? `${dir}/${filename}` : filename;
}

export function sanitizeUploadedFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replaceAll('\\', '/')
    .split('/')
    .pop()
    ?.replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'config.txt';
  return cleaned;
}

export async function readLocalTextFile(file: File): Promise<{
  filename: string;
  content: string;
  format: SharedFileFormat;
}> {
  if (file.size > MAX_SHARED_FILE_BYTES) {
    throw new Error(`「${file.name}」超过 2 MiB 大小限制`);
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) throw new Error(`「${file.name}」疑似二进制文件，仅支持 UTF-8 纯文本配置`);
  }
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`「${file.name}」不是有效的 UTF-8 文本文件`);
  }
  const filename = sanitizeUploadedFilename(file.name);
  return { filename, content, format: inferFormatFromPath(filename) };
}

type MutableFolder = {
  path: string;
  name: string;
  depth: number;
  virtual: boolean;
  folders: Map<string, MutableFolder>;
  files: TreeFileNode[];
};

function ensureFolder(root: MutableFolder, segments: string[], virtual: boolean): MutableFolder {
  let cursor = root;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const key = seg.toLowerCase();
    let next = cursor.folders.get(key);
    if (!next) {
      next = {
        path: segments.slice(0, i + 1).join('/'),
        name: seg,
        depth: i,
        virtual,
        folders: new Map(),
        files: [],
      };
      cursor.folders.set(key, next);
    } else if (!virtual) {
      next.virtual = false;
    }
    cursor = next;
  }
  return cursor;
}

function finalizeFolder(folder: MutableFolder): TreeFolderNode {
  const childFolders = [...folder.folders.values()]
    .map(finalizeFolder)
    .sort((a, b) => collator.compare(a.name, b.name));
  const childFiles = [...folder.files].sort((a, b) => collator.compare(a.name, b.name));
  const children: TreeNode[] = [...childFolders, ...childFiles];

  let totalCount = childFiles.length;
  let enabledCount = childFiles.filter((item) => item.file.enabled).length;
  for (const sub of childFolders) {
    totalCount += sub.totalCount;
    enabledCount += sub.enabledCount;
  }

  return {
    kind: 'folder',
    path: folder.path,
    name: folder.name,
    depth: folder.depth,
    virtual: folder.virtual && totalCount === 0,
    totalCount,
    enabledCount,
    hiddenCount: totalCount - enabledCount,
    children,
  };
}

export function buildDirectoryTree(
  files: SharedFileSummary[],
  virtualFolders: string[],
  options: { query: string; visibility: VisibilityFilter },
): TreeNode[] {
  const needle = options.query.trim().toLowerCase();
  const hasFilter = Boolean(needle) || options.visibility !== 'all';

  const root: MutableFolder = {
    path: '',
    name: '',
    depth: -1,
    virtual: false,
    folders: new Map(),
    files: [],
  };

  if (!hasFilter) {
    for (const rawFolder of virtualFolders) {
      const normalized = normalizePathInput(rawFolder);
      if (!normalized) continue;
      ensureFolder(root, normalized.split('/'), true);
    }
  }

  for (const file of files) {
    if (options.visibility === 'public' && !file.enabled) continue;
    if (options.visibility === 'hidden' && file.enabled) continue;
    if (needle) {
      const haystack = `${file.path} ${file.name} ${file.description}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    const parts = file.path.split('/').filter(Boolean);
    if (!parts.length) continue;
    const parent = parts.length > 1 ? ensureFolder(root, parts.slice(0, -1), false) : root;
    parent.files.push({
      kind: 'file',
      path: file.path,
      name: parts[parts.length - 1],
      depth: parts.length - 1,
      file,
    });
  }

  return finalizeFolder(root).children;
}

export function collectFolderPaths(nodes: TreeNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.kind === 'folder') {
      paths.push(node.path);
      paths.push(...collectFolderPaths(node.children));
    }
  }
  return paths;
}
