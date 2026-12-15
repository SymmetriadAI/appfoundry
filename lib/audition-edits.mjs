import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';

// Let an independent designer change how a task works without regenerating
// every translation, adapter and state transition in an already running view.
const edit = z.strictObject({
  pageIds: z.array(slug).min(1), from: z.int().positive(), to: z.int().positive(),
  replacement: z.string().max(100_000),
});
export const editsSchema = z.strictObject({
  edits: z.array(edit).min(1).max(48), css: z.string().max(100_000),
});

export const editInstructions = 'Propose the interaction as compact edits to the supplied numbered modules. Each edit replaces whole original lines. Set from to the first line number and to to the last, both inclusive and starting at 1. Use plain replacement JSX without line numbers. An empty replacement deletes those lines. Ranges on a page cannot overlap. To make the same change to identical lines on several pages, include their pageIds in one edit. A module with sameAs uses those exact lines except for its listed overrides. Keep unaffected modules, state, records, translations and handlers intact. Return only the changes and local CSS additions. A reskin alone cannot win.';

export function numberedViews(source) {
  const modules = [];
  let bytes = 2;
  let first;
  for (const { pageId, jsx } of source.pages) {
    if (Buffer.byteLength(jsx) > 180_000) return;
    const rows = jsx.split('\n');
    const lines = rows.map((line, i) => (i + 1) + ' ' + line);
    // Route wrappers sometimes differ only in their entry point.
    const overrides = first?.length === rows.length && lines.filter((_, i) => rows[i] !== first[i]);
    const module = overrides && overrides.length < rows.length / 4
      ? { pageId, sameAs: modules[0].pageId, lines: overrides } : { pageId, lines };
    bytes += Buffer.byteLength(JSON.stringify(module)) + Number(Boolean(first));
    if (bytes > 180_000) return;
    modules.push(module);
    first ??= rows;
  }
  return modules;
}

export function applyEdits(source, response) {
  const { edits, css } = editsSchema.parse(response);
  const originals = new Map(source.pages.map(({ pageId, jsx }) => [pageId, jsx.split('\n')]));
  const pending = new Map(source.pages.map(({ pageId }) => [pageId, []]));
  for (const change of edits) {
    const { pageIds, from, to } = change;
    let prior;
    for (const id of pageIds) {
      const lines = originals.get(id);
      assert(lines && from <= to && to <= lines.length, 'Invalid page or line range for ' + id);
      const current = lines.slice(from - 1, to).join('\n');
      assert(prior === undefined || prior === current, 'Shared edits must match the same lines on all targets.');
      prior = current;
      pending.get(id).push(change);
    }
  }
  const pages = source.pages.map(({ pageId }) => {
    const lines = originals.get(pageId);
    const parts = [];
    let start = 0;
    for (const { from, to, replacement } of pending.get(pageId).sort((a, b) => a.from - b.from)) {
      assert(from > start, 'Overlapping edits for ' + pageId);
      if (start < from - 1) parts.push(lines.slice(start, from - 1).join('\n'));
      if (replacement) parts.push(replacement);
      start = to;
    }
    if (start < lines.length) parts.push(lines.slice(start).join('\n'));
    const jsx = parts.join('\n');
    assert(jsx.trim() && Buffer.byteLength(jsx) <= 1_000_000, 'Invalid edited module for ' + pageId);
    return { pageId, jsx };
  });
  assert(pages.some((page, i) => page.jsx.trim() !== source.pages[i].jsx.trim()), 'Change the interaction in JSX.');
  return { pages, css };
}
