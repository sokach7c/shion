import type { ClashMeta, RuleTarget } from '@/apis/clash';
import { parseTargetKey } from '@/pages/clash/editor/state/sources';

export function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export type TargetOption = { value: string; label: string; kind: 'literal' | 'module' | 'custom' };

export function supportsNoResolve(types: ClashMeta['customRuleTypes'], type: string) {
  return type === 'RULE-SET' || Boolean(types[type]?.noResolve);
}

export function normalizeValue(
  type: string,
  value: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: false, error: '规则值不能为空' };
  if (/[\r\n]/.test(trimmed)) return { ok: false, error: '规则值不能包含换行' };
  if (type.endsWith('PORT') && !/^\d{1,5}(-\d{1,5})?$/.test(trimmed)) return { ok: false, error: '端口格式无效' };
  if (type === 'DOMAIN-REGEX' || type === 'PROCESS-NAME-REGEX' || type === 'PROCESS-PATH-REGEX') {
    try {
      new RegExp(trimmed);
    } catch {
      return { ok: false, error: '正则表达式无效' };
    }
  }
  return { ok: true, value: trimmed };
}

type BatchItem = {
  line: number;
  raw: string;
  status: 'ready' | 'duplicate' | 'error';
  message: string;
  rule?: { type: string; value: string; target: RuleTarget; noResolve: boolean };
};

/** 按逗号拆分，支持双引号包裹含逗号的字段 */
function splitCsv(line: string) {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      parts.push(current.trim());
      current = '';
    } else current += ch;
  }
  parts.push(current.trim());
  return parts;
}

export function parseBatch(
  text: string,
  options: {
    defaultType: string;
    defaultTarget: string;
    defaultNoResolve: boolean;
    targets: TargetOption[];
    types: ClashMeta['customRuleTypes'];
    existing: Set<string>;
  },
): BatchItem[] {
  const byName = new Map(options.targets.map((t) => [t.label.trim(), t.value]));
  const seen = new Set(options.existing);
  const items: BatchItem[] = [];
  for (const [index, rawLine] of text.split('\n').entries()) {
    const raw = rawLine.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
    const line = index + 1;
    const fail = (message: string) => {
      items.push({ line, raw, status: 'error', message });
    };
    let type = options.defaultType;
    let value = raw;
    let targetKeyValue = options.defaultTarget;
    let noResolve = options.defaultNoResolve;
    const parts = splitCsv(raw);
    const head = parts[0]?.toUpperCase() ?? '';
    if (isHttpUrl(raw)) {
      type = 'RULE-SET';
    } else if (parts.length > 1 && (options.types[head] || head === 'RULE-SET')) {
      type = head;
      let rest = parts.slice(1);
      noResolve = false;
      if (rest.at(-1)?.toLowerCase() === 'no-resolve') {
        noResolve = true;
        rest = rest.slice(0, -1);
      }
      const commaPayload =
        Boolean(options.types[type]?.commaPayload) || ['AND', 'OR', 'NOT', 'SUB-RULE'].includes(type);
      const last = rest.at(-1);
      if (rest.length > 1 && last && byName.has(last)) {
        targetKeyValue = byName.get(last) as string;
        rest = rest.slice(0, -1);
      } else if (rest.length > 1 && !commaPayload) {
        fail(`未知目标：${last}`);
        continue;
      }
      value = commaPayload ? rest.join(',') : (rest[0] ?? '');
      if (!commaPayload && rest.length > 1) {
        fail('字段过多');
        continue;
      }
    } else if (parts.length > 1 && /^[A-Z][A-Z0-9-]*$/.test(head)) {
      fail(`不支持的规则类型：${parts[0]}`);
      continue;
    }
    if (type === 'RULE-SET') {
      if (!isHttpUrl(value)) {
        fail('规则集链接仅支持 http/https');
        continue;
      }
      if (targetKeyValue.startsWith('literal:')) {
        fail('规则集需要指定代理组');
        continue;
      }
    } else {
      const normalized = normalizeValue(type, value);
      if (!normalized.ok) {
        fail(normalized.error);
        continue;
      }
      value = normalized.value;
    }
    const ruleNoResolve = noResolve && supportsNoResolve(options.types, type);
    const key = `${type}|${value}|${targetKeyValue}`;
    const rule = { type, value, target: parseTargetKey(targetKeyValue), noResolve: ruleNoResolve };
    if (seen.has(key)) {
      items.push({ line, raw, status: 'duplicate', message: '重复规则', rule });
      continue;
    }
    seen.add(key);
    items.push({ line, raw, status: 'ready', message: type === 'RULE-SET' ? '待识别规则集' : '可导入', rule });
  }
  return items;
}
