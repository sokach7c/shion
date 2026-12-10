import type { AxiosError, AxiosInstance, AxiosRequestConfig, AxiosResponse, Method } from 'axios';
import axios from 'axios';
import { AUTH_EXPIRED_EVENT, AUTH_FORBIDDEN_EVENT, getAuthContext } from '@/utils/auth';
import { apiBase, isPortalLinkEntry } from '@/utils/base-path';

declare module 'axios' {
  interface AxiosRequestConfig {
    shionRevision?: number;
    skipSessionContext?: boolean;
  }
}

/**
 * 查询参数序列化（与原 query-string 默认行为一致）：键按字母排序，undefined 省略，null 只写键名，
 * 数组重复键名（`a=1&a=2`），其余值转为字符串并按 RFC 3986 编码。
 */
const strictEncode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export function serializeParams(params: Record<string, unknown> | undefined | null): string {
  if (!params) return '';
  const parts: string[] = [];
  for (const key of Object.keys(params).sort()) {
    const raw = params[key];
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (value === undefined) continue;
      parts.push(value === null ? strictEncode(key) : `${strictEncode(key)}=${strictEncode(String(value))}`);
    }
  }
  return parts.join('&');
}

/** 成功响应信封；成败由 HTTP 状态表达。 */
interface ApiResponse<T> {
  data: T;
}

/** 错误响应信封：`msg` 为可展示说明，`error_code` 为稳定业务错误码。 */
interface ApiErrorResponse {
  error_code?: string;
  msg?: string;
  detail?: string;
}

const statusCodeMessages: Record<number, string> = {
  400: '请求错误(400)',
  401: '未授权，请重新登录(401)',
  403: '拒绝访问(403)',
  404: '请求出错(404)',
  408: '请求超时(408)',
  409: '数据冲突(409)',
  422: '请求参数校验失败(422)',
  500: '服务器错误(500)',
  501: '服务未实现(501)',
  502: '网络错误(502)',
  503: '服务不可用(503)',
  504: '网络超时(504)',
};

const http: AxiosInstance = axios.create({
  baseURL: apiBase,
  timeout: 30_000,
  withCredentials: true,
});

http.interceptors.request.use((config) => {
  const context = getAuthContext();
  config.shionRevision = context.revision;
  config.headers.set('X-Shion-Request', '1');
  if (isPortalLinkEntry) config.headers.set('X-Shion-Portal', '1');
  if (!config.skipSessionContext) {
    if (context.sessionId && !config.headers.has('X-Shion-Session'))
      config.headers.set('X-Shion-Session', context.sessionId);
    if (context.csrfToken && !config.headers.has('X-CSRF-Token')) config.headers.set('X-CSRF-Token', context.csrfToken);
  }
  return config;
});

/** A response to a request sent under a previous session must never reach the current one. */
function rejectStale(config: AxiosRequestConfig | undefined) {
  if (config && config.shionRevision !== getAuthContext().revision)
    throw new DOMException('登录状态已变化，请重新加载', 'AbortError');
}

http.interceptors.response.use(
  (response: AxiosResponse) => {
    rejectStale(response.config);
    if (response.config.responseType === 'blob' && response.data instanceof Blob) {
      return response;
    }

    const result = response.data as ApiResponse<unknown> | null;
    if (result && typeof result === 'object' && 'data' in result) {
      return response;
    }
    throw new Error('服务器响应格式无效');
  },
  async (error: AxiosError<ApiErrorResponse | Blob>) => {
    if (axios.isCancel(error)) {
      return Promise.reject(new DOMException('请求已取消', 'AbortError'));
    }
    rejectStale(error.config);
    if (!error.response) {
      return Promise.reject(new Error('网络连接失败，请检查后端服务是否已启动'));
    }

    const { status, data } = error.response;
    // A late response from an old account must not end or refresh the current session.
    const context = getAuthContext();
    const currentSession = context.sessionId && !error.config?.skipSessionContext;
    if (error.response.headers['x-shion-session-changed'] === '1' && currentSession) {
      // Refresh the cookie session through the existing auth listener; never replay the request.
      window.dispatchEvent(new CustomEvent(AUTH_FORBIDDEN_EVENT, { detail: { block: true } }));
    } else if ((status === 401 || (isPortalLinkEntry && status === 404)) && currentSession) {
      // 伪装开启时门户会话失效被网关统一伪装成 404，与 401 等同处理。
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    } else if (status === 403 && currentSession) {
      window.dispatchEvent(new Event(AUTH_FORBIDDEN_EVENT));
    }

    let errorData: ApiErrorResponse | undefined;
    if (data instanceof Blob) {
      try {
        errorData = JSON.parse(await data.text()) as ApiErrorResponse;
      } catch {
        // 非 JSON 错误响应使用 HTTP 状态对应的提示。
      }
    } else {
      errorData = data;
    }
    const errorMessage =
      errorData?.msg ||
      errorData?.detail ||
      statusCodeMessages[status] ||
      '服务器暂时未响应，请刷新页面并重试。若无法解决，请联系管理员';
    return Promise.reject(Object.assign(new Error(errorMessage), { status, code: errorData?.error_code }));
  },
);

async function request<T = unknown>(config: AxiosRequestConfig): Promise<T> {
  const response = await http.request<ApiResponse<T>>(config);
  return response.data.data;
}

function requestNative<T = unknown>(config: AxiosRequestConfig): Promise<AxiosResponse<T>> {
  return http.request<T>(config);
}

function createRequest(method: Method) {
  return <T = unknown>(url: string, params?: object, config?: AxiosRequestConfig): Promise<T> => {
    return request<T>({
      method,
      url,
      [method === 'get' ? 'params' : 'data']: params,
      ...(method === 'get'
        ? {
            paramsSerializer: (value) => serializeParams(value),
          }
        : {}),
      ...config,
    });
  };
}

function download(url: string, params?: object, config?: AxiosRequestConfig): Promise<AxiosResponse<Blob>> {
  return requestNative<Blob>({
    method: 'get',
    url,
    responseType: 'blob',
    params,
    paramsSerializer: (value) => serializeParams(value),
    ...config,
  });
}

function upload<T = unknown>(url: string, data?: Record<string, unknown>, config?: AxiosRequestConfig): Promise<T> {
  const formData = new FormData();
  Object.entries(data ?? {}).forEach(([key, value]) => {
    if (value === undefined || value === null) {
      return;
    }
    formData.append(key, value instanceof Blob ? value : String(value));
  });
  return request<T>({
    method: 'post',
    url,
    data: formData,
    headers: {
      'Content-Type': 'multipart/form-data',
    },
    ...config,
  });
}

export const requestClient = {
  get: createRequest('get'),
  post: createRequest('post'),
  put: createRequest('put'),
  patch: createRequest('patch'),
  del: createRequest('delete'),
  request,
  requestNative,
  download,
  upload,
};
