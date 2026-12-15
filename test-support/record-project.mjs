// A library can have two events with the same title on different days.
// Their dates, order, and lifetime are explicit parts of this product.
export const recordRun = { id: 'library', mode: 'new', platforms: ['web'], protocolVersion: 32, requirementsPolicy: 2 };

const control = (key, role, name) => ({ key, role, name, state: 'ready', critical: true });
const on = (feature, control, action, extra) => ({ feature, control, action, ...extra });
const at = (control, action, extra) => on('reading', control, action, extra);
const list = (...items) => at('saved', 'records', { items, match: 'ordered', source: 'prd-1' });
const save = (id, daysFromToday) => [
  at('title', 'fill', { value: 'Letters' }),
  at('day', 'selectDate', { date: { daysFromToday, timeZone: 'UTC', formats: ['iso'] } }),
  at('title', 'capture', { as: id + '-title', read: 'value' }),
  at('day', 'capture', { as: id + '-date', read: 'date' }),
  at('save', 'click'),
];
const reload = () => at('saved', 'reload', { source: 'prd-4' });

function feature(id, route, title, controls, expected) {
  return {
    id, title, kind: 'action', needs: [1], steps: [1], edges: [1], expected,
    decisions: {
      failure: { source: 'default', value: 'Keep the selection and offer retry.' },
      duplicates: { source: 'default', value: 'Store a title and day pair only once.' },
    },
    page: { id, route, states: ['ready'], controls },
  };
}

export function recordProject() {
  const reading = feature('reading', '/reading', 'Save an event', [
    control('title', 'textbox', 'Title'), control('day', 'button', 'Day'), control('save', 'button', 'Save'),
    control('saved', 'region', 'Saved events'), control('clear', 'button', 'Clear all'),
  ], 'Keep distinct events and preserve removals after reload.');
  const detail = feature('detail', '/detail/:event', 'Open a saved event', [
    control('title', 'status', 'Event title'), control('day', 'status', 'Day'), control('back', 'link', 'Events'),
  ], 'Show the selected title and original day.');
  const journey = { id: 'saved-events', locale: 'en',
    records: ['early', 'late'].map(id => ({ id, role: 'link', name: [
      { capture: id + '-title' }, ' ', { capture: id + '-date', format: 'long' },
    ] })),
    steps: [
      ...save('early', 1), ...save('late', 2),
      { ...list('late', 'early'), differBy: ['late-date', 'early-date'] },
      at('saved', 'openRecord', { record: 'early', source: 'prd-2' }),
      on('detail', 'title', 'assert', { read: 'text', source: 'prd-2', expect: { sameAs: 'early-title' } }),
      on('detail', 'day', 'assert', { read: 'date', source: 'prd-2', expect: { sameAs: 'early-date' } }),
      on('detail', 'back', 'click'), list('late', 'early'),
      at('saved', 'removeRecord', { record: 'early', button: 'Remove', source: 'prd-3' }),
      list('late'), reload(), at('clear', 'click'),
      at('saved', 'records', { items: [], match: 'exact', empty: 'No saved events', source: 'prd-4' }), reload(),
    ],
  };
  reading.page.journeys = [journey];
  const features = [reading, detail];
  const brief = {
    version: 2, audiences: [{ id: 'reader', name: 'Reader', needs: ['Keep a reading schedule.'] }],
    flows: [{ id: 'events', platform: 'web', audienceId: 'reader', steps: ['Manage saved events'],
      edgeCases: ['The schedule failed to load.'], trigger: 'Plan a library visit', success: 'Review the saved schedule.', features }],
    assurance: { version: 1,
      links: ['idea-1', 'prd-1', 'prd-2', 'prd-3', 'prd-4'].map(source => ({
        source, targets: ['idea-1', 'prd-2'].includes(source) ? ['reading', 'detail'] : ['reading'],
      })),
      rules: features.map(f => ({ feature: f.id, entity: 'event', access: { reader: 'allow' }, effects: {},
        exceptions: [{ edge: 1, expected: 'Keep the current selection and offer retry.' }] })),
    },
  };
  const request = { brief, platforms: ['web'], idea: 'Let readers plan library events and review saved selections.',
    productMarkdown: [
      'Save Letters for tomorrow and the next day as distinct events by title and day in newest-first order.',
      'Open the earlier event from saved events and show its title and original day on the detail page.',
      'Remove the earlier event alone and keep the later event.',
      'Keep the remaining events after reload and show No saved events both before and after reload when cleared.',
    ].join('\n') };
  const acceptance = { cases: [{ id: 'schedule', kind: 'functional', platform: 'web',
    featureIds: ['reading', 'detail'], flowIds: ['events'], facts: { saved: true } }] };
  return { brief, reading, detail, journey, request, acceptance };
}
