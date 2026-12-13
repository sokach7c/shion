import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { isPortalLinkEntry } from '@/utils/base-path';
import { installFocusModality } from './lib/focus-modality';

if (isPortalLinkEntry) window.history.replaceState(null, '', window.location.pathname);
const App =
  import.meta.env.MODE === 'portal' || (import.meta.env.DEV && isPortalLinkEntry)
    ? lazy(() => import('./PortalApp'))
    : lazy(() => import('./App'));

const root = document.getElementById('root');
if (!root) throw new Error('缺少 #root 挂载节点');
installFocusModality();

createRoot(root).render(
  <StrictMode>
    <Suspense fallback={null}>
      <App />
    </Suspense>
  </StrictMode>,
);
