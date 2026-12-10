import { requestClient } from '@/utils/request';
import type { Dto } from './dto';

export type ToolFact = Dto<'ToolFactView'>;
export type ToolStructuredResult = Dto<'ToolStructuredResult'>;
export type ToolParamOption = Dto<'ToolParamOptionView'>;
export type ToolParam = Dto<'ToolParamView'>;
export type ToolAction = Dto<'ToolActionView'>;
export type ToolDefinition = Dto<'ToolDefinitionView'>;
export type ToolCatalog = Dto<'ToolCatalogResponse'>;
export type ToolInspectResult = Dto<'ToolInspectResponse'>;
export type ToolRunPayload = Dto<'ToolRunRequest'>;
export type ToolExecution = Dto<'ToolExecutionView'>;
export type ToolExecutionList = Dto<'ToolExecutionListResponse'>;

export function listToolsApi(signal?: AbortSignal) {
  return requestClient.get<ToolCatalog>('/tools', undefined, { signal });
}

export function inspectClientToolApi(clientId: string, toolId: string, signal?: AbortSignal) {
  return requestClient.get<ToolInspectResult>(`/clients/${clientId}/tools/${toolId}/inspect`, undefined, {
    signal,
    timeout: 25_000,
  });
}

export function runClientToolApi(clientId: string, toolId: string, payload: ToolRunPayload) {
  return requestClient.post<ToolExecution>(`/clients/${clientId}/tools/${toolId}/run`, payload, {
    timeout: 25_000,
  });
}

export function listClientToolExecutionsApi(
  clientId: string,
  params?: { tool_id?: string; limit?: number },
  signal?: AbortSignal,
) {
  return requestClient.get<ToolExecutionList>(`/clients/${clientId}/tools/executions`, params, { signal });
}

export function getClientToolExecutionApi(clientId: string, executionId: string, logOffset = 0, signal?: AbortSignal) {
  return requestClient.get<ToolExecution>(
    `/clients/${clientId}/tools/executions/${executionId}`,
    logOffset > 0 ? { log_offset: logOffset } : undefined,
    { signal, timeout: 20_000 },
  );
}

export function cancelClientToolExecutionApi(clientId: string, executionId: string) {
  return requestClient.post<ToolExecution>(`/clients/${clientId}/tools/executions/${executionId}/cancel`, undefined, {
    timeout: 20_000,
  });
}
