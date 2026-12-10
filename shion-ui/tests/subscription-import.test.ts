import { expect, it } from 'vitest';
import {
  clashImportUrl,
  singboxImportUrl,
  supportsClashImport,
  supportsSingboxImport,
} from '@/features/subscription/links/link-utils';

const url = 'https://dl.example.net/s/Ab3dEf6hIj9kLm2n?target=singbox';

it('builds the sing-box remote profile import link named after the subscription host', () => {
  expect(singboxImportUrl(url)).toBe(`sing-box://import-remote-profile?url=${encodeURIComponent(url)}#dl.example.net`);
  expect(singboxImportUrl('not a url')).toBe('sing-box://import-remote-profile?url=not%20a%20url#subscription');
});

it('offers one-click import only for the matching client format', () => {
  expect(supportsSingboxImport('singbox')).toBe(true);
  expect(supportsSingboxImport('auto')).toBe(false);
  expect(supportsClashImport('singbox')).toBe(false);
  expect(clashImportUrl(url)).toBe(`clash://install-config?url=${encodeURIComponent(url)}`);
});
