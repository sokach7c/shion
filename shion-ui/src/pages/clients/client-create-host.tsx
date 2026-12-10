import { useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useClientActions } from '@/pages/clients/use-client-actions';
import { useLayoutStore } from '@/stores/layout';

/**
 * 全局「接入服务器」弹窗宿主，挂在布局中：侧边栏按钮递增 `clientCreate` 后在当前页打开接入弹窗，
 * 登记成功后才跳转到客户端管理；取消或关闭不离开当前页面。首次请求时才载入（布局按需挂载），
 * 因此挂载时已有的请求也会打开弹窗。
 */
export function ClientCreateHost() {
  const navigate = useNavigate();
  const request = useLayoutStore((state) => state.clientCreate);
  const actions = useClientActions({ onCreated: () => navigate('/clients') });
  const create = useRef(actions.create);
  useLayoutEffect(() => {
    create.current = actions.create;
  }, [actions.create]);
  const handled = useRef(0);

  useEffect(() => {
    if (request === handled.current) return;
    handled.current = request;
    create.current();
  }, [request]);

  return actions.dialog;
}
