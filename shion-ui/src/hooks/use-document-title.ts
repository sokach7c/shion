import { useEffect } from 'react';
import { setDocumentTitle } from '@/utils/title';

/** Sets the tab title while the calling component is mounted (for titles not known by the route). */
export function useDocumentTitle(title?: string) {
  useEffect(() => {
    setDocumentTitle(title);
  }, [title]);
}
