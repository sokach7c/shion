import type { ClashNode } from '@/apis/clash';
import type { Dto } from '@/apis/dto';
import type { ExternalNode } from '@/services/nodes/model';
import { requestClient } from '@/utils/request';

export function listExternalNodesApi(signal?: AbortSignal) {
  return requestClient.get<ExternalNode[]>('/external-nodes', undefined, { signal });
}

export function importExternalNodesApi(source: string, items: { config: ClashNode; original_link: string | null }[]) {
  return requestClient.post<{ ids: string[]; imported: number }>(
    '/external-nodes/import',
    { source, items },
    { timeout: 120_000 },
  );
}

export function deleteExternalNodeApi(ids: string[]) {
  return requestClient.del('/external-nodes', { ids });
}

// 后端节点是开放字典；UI 使用已有的规范节点字段类型。
type ParsedNodes = Omit<Dto<'ParseResult'>, 'nodes'> & { nodes: ClashNode[] };
type ImportedSource = Omit<Dto<'SourceImportResult'>, 'parseResult'> & { parseResult: ParsedNodes };

export function parseExternalNodesApi(content: string) {
  return requestClient.post<ParsedNodes>('/external-nodes/parse', { content });
}

/** 拉取并解析外部节点订阅，不保存订阅 URL。 */
export function importExternalNodeSourceApi(url: string) {
  return requestClient.post<ImportedSource>('/external-nodes/source-import', { url }, { timeout: 180_000 });
}
