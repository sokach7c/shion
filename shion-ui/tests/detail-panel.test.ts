import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { useDetailPanel } from '@/components/table/hooks/use-detail-panel';
import { useRetained } from '@/hooks/use-dialog-content';

function DetailPanelProbe({ onRender }: { onRender: () => void }) {
  onRender();
  const rows = [{ id: 'u1', usage: { billed: 12, limit: 100 }, bindings: [{ key: '1:in' }] }];
  const panel = useDetailPanel(rows, (row) => row.id);
  if (panel.selectedId === null) panel.open('u1');
  return createElement('span', null, panel.selected ? `${panel.selected.id}:${panel.selected.usage.billed}` : 'none');
}

function RetainedProbe({ onRender }: { onRender: () => void }) {
  onRender();
  const [open, setOpen] = useState(false);
  const entry = open ? { id: 'plan:1', usage: { billed: 5, limit: 50 }, period: { enabled: true } } : null;
  const retained = useRetained(entry);
  if (!open) setOpen(true);
  return createElement('span', null, retained ? `${retained.id}:${retained.usage.billed}` : 'none');
}

it('useDetailPanel does not loop when rows are freshly derived nested objects on each render', () => {
  let renders = 0;
  expect(
    renderToStaticMarkup(
      createElement(DetailPanelProbe, {
        onRender: () => {
          renders += 1;
        },
      }),
    ),
  ).toBe('<span>u1:12</span>');
  expect(renders).toBeLessThan(5);
});

it('useRetained does not loop when passed freshly derived nested objects', () => {
  let renders = 0;
  expect(
    renderToStaticMarkup(
      createElement(RetainedProbe, {
        onRender: () => {
          renders += 1;
        },
      }),
    ),
  ).toBe('<span>plan:1:5</span>');
  expect(renders).toBeLessThan(5);
});
