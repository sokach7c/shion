import type { XrayConfig, XrayOutbound } from '@/services/xray/types';
import { requestClient } from '@/utils/request';
import type { Dto } from './dto';
import { type EditorDto, editorFromDto, editorToDto } from './xray';

export type WarpOperation = {
  id: string;
  action: string;
  status: string;
  result: {
    account_status?: string | null;
    draft?: string | null;
    version?: number | null;
    message?: string | null;
    error?: string | null;
  };
  updated_at: string;
};

export type WarpState = {
  status: string;
  device_id?: string;
  addr_v4?: string | null;
  addr_v6?: string | null;
  license_active?: boolean;
  revision: string;
  reported_at?: string | null;
  operations: WarpOperation[];
};

type WarpStateDto = Omit<WarpState, 'device_id'> & { device_id: string | null };

function warpStateFromDto(state: WarpStateDto): WarpState {
  return { ...state, device_id: state.device_id ?? undefined };
}

export function getWarpStateApi(id: string, signal?: AbortSignal) {
  return requestClient.get<WarpStateDto>(`/clients/${id}/warp`, undefined, { signal }).then(warpStateFromDto);
}

export function operateWarpApi(id: string, body: Dto<'app__schemas__warp__Operation'>) {
  return requestClient.post<{ task_id: string }>(`/clients/${id}/warp/operations`, body);
}

export async function getWarpDraftApi(
  id: string,
  body: { base: number; editor: XrayConfig; outbound_template: XrayOutbound },
) {
  const result = await requestClient.post<{ base: number; editor: EditorDto }>(`/clients/${id}/warp/draft`, {
    ...body,
    editor: editorToDto(body.editor),
    outbound_template: editorToDto(body.outbound_template),
  });
  return { ...result, editor: editorFromDto(result.editor) };
}

export function reconcileWarpApi(id: string, operation_id?: string) {
  return requestClient.post<WarpStateDto>(`/clients/${id}/warp/reconcile`, { operation_id }).then(warpStateFromDto);
}
