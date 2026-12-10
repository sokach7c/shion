import { apiBase } from '@/utils/base-path';

export const fakeSiteCoverUrl = (siteId: string, revision: string) =>
  `${apiBase}/fake-sites/covers/${siteId}?v=${revision}`;
