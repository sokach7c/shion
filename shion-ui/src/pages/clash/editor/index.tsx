import { useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { EditorView } from '@/pages/clash/editor/editor-view';
import { useEditorStore } from '@/pages/clash/editor/state/store';

export default function ClashEditorPage() {
  const { id } = useParams();
  const location = useLocation();
  const route = `${id ?? 'new'}${location.search}`;
  const [mount, setMount] = useState({ route, id, key: 0 });
  // 切换订阅时重新挂载以载入新草稿；新建后保存跳转到自身 id 时保留当前草稿与弹窗
  if (mount.route !== route) {
    const justCreated = mount.id === undefined && id !== undefined && useEditorStore.getState().subscription?.id === id;
    setMount({ route, id, key: justCreated ? mount.key : mount.key + 1 });
  }
  return <EditorView key={mount.key} subscriptionId={id ?? null} />;
}
