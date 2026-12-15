import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';
import { passive, requireSource, sameLocator } from './web-assertions.mjs';

export const recordGuide = 'For saved items, confirm the owner, key, lifetime, ordering, duplicate handling and retained fields. Capture non-secret key fields together before saving. In a journey declare records:[{id,role:"link"|"button",name:[{capture:"title"}," ",{capture:"day",format:"long"}]}]. Use date formats iso, long, short, short-weekday. If the date is a separate description, keep the action name literal and declare dateDescription:{capture,format} on the record. Reference the visible time in the same row with aria-describedby. For a picker displaying Label (CODE) use {capture,label:"Label"} to render just that exact label in a history name. Always compare the entire captured value including the code on arrival. Target a named region or group containing one listitem per record. Match each item by its visible and accessible action name, including a visible time for a date. Use {action:"records",feature,control,source,match:"contains"|"exact"|"ordered",items:[id]}. To prove two saved records coexist and differ in exactly one key field, add differBy:[firstCapture,secondCapture] to records in the same order as items. For empty use match:"exact",items:[],empty:"visible message" and prove it was populated. Immediately follow records with openRecord or removeRecord on that collection with record:id and source. After openRecord compare all captured keys via assert sameAs. For same-page recall observe a newly visible result first. For removeRecord declare button:"Remove" in the row and check the exact remaining records. To check persistence add {action:"reload",feature,control,source,repeat:1} after one or more consecutive comparisons on that feature, matching the last control. The worker repeats those comparisons after a real reload. Use read:"itemCount" on a named collection with a positive integer fact to assert exact result cardinality. Use full journeys only.';

// Literals compose a rendered label. They can never supply a record key.
const literal = z.string().trim().min(1).max(160).refine(v => !/^(?:tbd|unknown|待定|\?+)$/i.test(v));
const dateFormat = z.enum(['iso', 'short', 'long', 'short-weekday']);
const part = z.union([
  z.strictObject({ capture: slug, format: dateFormat.optional() }),
  z.strictObject({ capture: slug, label: literal }),
]);
export const recordSchema = z.array(z.strictObject({
  id: slug, role: z.enum(['button', 'link']),
  dateDescription: z.strictObject({ capture: slug, format: dateFormat }).optional(),
  name: z.array(z.union([part, z.string().min(1).max(80)])).min(1).max(17),
})).min(1).max(12).optional();

export const recordSteps = reference => {
  const ref = { ...reference, source: slug };
  return [
    z.strictObject({ ...ref, action: z.literal('records'), match: z.enum(['contains', 'exact', 'ordered']),
      items: z.array(slug).max(12), empty: literal.optional(), differBy: z.tuple([slug, slug]).optional() }),
    z.strictObject({ ...ref, action: z.literal('openRecord'), record: slug }),
    z.strictObject({ ...ref, action: z.literal('removeRecord'), record: slug, button: literal }),
    z.strictObject({ ...ref, action: z.literal('reload'), repeat: z.int().min(1).max(12).optional() }),
  ];
};

export const recordAction = action => ['records', 'openRecord', 'removeRecord', 'reload'].includes(action);

export function expandReloads({ steps, id, records, preview }, run) {
  if (!records && !steps.some(s => recordAction(s.action))) return steps;
  assert(run.protocolVersion >= 32, id + ' record and persistence checks require protocol v32');
  assert(!preview, id + ' records and reloads require a full application');
  const result = [];
  for (const step of steps) {
    if (step.action !== 'reload') {
      result.push(step);
      continue;
    }
    const n = step.repeat ?? 1;
    const block = result.slice(-n);
    const last = block.at(-1);
    assert(last && last.feature === step.feature && last.control === step.control && block.length === n &&
      block.every(s => !s.restoredFrom && s.feature === step.feature &&
        (['value', 'assert', 'records'].includes(s.action) || s.action === 'observe' && s.absent)) &&
      result.some(s => ['click', 'fill', 'selectDate', 'check', 'removeRecord', 'openRecord'].includes(s.action)),
    id + ' reload requires earlier work and a contiguous block of comparisons ending on its own control');
    const start = result.length - n + 1;
    result.push(step, ...block.map((s, i) => ({ ...structuredClone(s), restoredFrom: start + i })));
  }
  assert(result.length <= 40, id + ' too many steps after expanding reload checks');
  return result;
}

const components = item => item.dateDescription ? [...item.name, item.dateDescription] : item.name;
export const recordFields = item => components(item).filter(part => typeof part !== 'string');

// All fields in a compound key come from the same moment in the journey.
// Two snapshots of one input taken across edits are not two independent fields.
function keyOf(item, captures, steps, i, locale, where, used) {
  const parts = recordFields(item);
  assert(parts.length && parts.length <= 8 && parts.filter(p => p.format).length <= 1,
    where + ' needs a captured identity with at most one date');
  const inputs = [];
  for (const { capture, format, label } of parts) {
    const prior = captures.get(capture);
    assert(prior && (format ? prior.step.read === 'date' : label ? prior.step.read === 'value' :
      ['text', 'value'].includes(prior.step.read)),
      where + ' invalid identity field or date format ' + capture);
    assert(inputs.every(({ step, epoch }) => epoch === prior.epoch &&
      step.target.pageId === prior.step.target.pageId && !sameLocator(step.target, prior.step.target, locale)),
    where + ' requires distinct fields captured together');
    inputs.push(prior);
    used.add(capture);
  }
  const commit = steps.slice(inputs[0].index + 1, i).find(s => !passive(s.action));
  assert(commit?.action === 'click', where + ' must save or leave the captured record before any further edit');
}

// One controlled difference across two distinct saves. Comparing arbitrary
// unrelated strings would let a change of title masquerade as a date test.
function verifyDifference({ items, differBy }, captures, locale, where) {
  const [left, right] = items;
  assert(items.length === 2 && left.role === right.role && left.name.length === right.name.length &&
    Boolean(left.dateDescription) === Boolean(right.dateDescription),
    where + ' differBy requires two records with the same presentation');
  let paired = false;
  const rightParts = components(right);
  for (const [i, a] of components(left).entries()) {
    const b = rightParts[i];
    if (typeof a === 'string' || typeof b === 'string') {
      assert(a === b, where + ' incompatible record labels');
      continue;
    }
    const first = captures.get(a.capture), second = captures.get(b.capture);
    assert(a.format === b.format && Boolean(a.label) === Boolean(b.label) &&
      first.epoch !== second.epoch && first.step.read === second.step.read &&
      first.step.target.pageId === second.step.target.pageId && sameLocator(first.step.target, second.step.target, locale),
    where + ' differBy needs the same fields from separate saves');
    if (a.capture === differBy[0] && b.capture === differBy[1]) paired = true;
  }
  assert(paired, where + ' differBy must name corresponding captures in item order');
}

function verifyOpen(step, item, after, locale, where) {
  const first = after[0];
  assert(first && ['observe', 'assert'].includes(first.action), where + ' needs an immediate destination');
  if (first.target.pageId === step.target.pageId) {
    assert(first.action === 'observe' && !first.target.absent && !sameLocator(first.target, step.target, locale),
      where + ' same-page recall needs a newly visible destination');
    step.fresh = first.target;
  }
  const keys = recordFields(item).map(part => part.capture);
  const readings = [];
  for (const next of after) {
    if (!passive(next.action) || next.target.pageId !== first.target.pageId || next.restoredFrom) break;
    if (next.action !== 'assert' || !keys.includes(next.expect.sameAs)) continue;
    assert(readings.every(other => !sameLocator(next.target, other.target, locale)),
      where + ' requires independent destination fields');
    readings.push(next);
  }
  assert(keys.every(key => readings.some(s => s.expect.sameAs === key)),
    where + ' must compare every identity field at the destination before another action');
}

function verifyRemoval(step, before, after, where) {
  const keep = before.items.map(item => item.id).filter(id => id !== step.record);
  assert(before.match !== 'contains' && after?.action === 'records' && after.target.id === step.target.id &&
    after.match !== 'contains' && after.items.length === keep.length && keep.every(id => after.items.includes(id)),
  where + ' removeRecord must prove the exact remaining set in the same collection');
}

export function bindRecords(id, records = [], steps, brief, locale, active) {
  const used = new Set();
  const byId = new Map(records.map(r => [r.id, r]));
  assert(records.length === byId.size, id + ' duplicate record declaration');
  const seen = new Set(), captures = new Map();
  let epoch = 0;
  for (const [i, step] of steps.entries()) {
    if (step.action === 'capture') captures.set(step.as, { step, index: i, epoch });
    if (!passive(step.action)) epoch++;
    if (!recordAction(step.action)) continue;
    const where = id + ' step ' + (i + 1);
    const { action, target, source, record } = step;
    if (active) requireSource(brief, target.feature, source, where);
    if (action === 'reload') {
      assert(steps.slice(i - (step.repeat ?? 1), i).every(s => s.target.state === target.state),
        where + ' reload comparisons must belong to one page state');
      continue;
    }
    assert(['region', 'group', 'complementary', 'dialog'].includes(target.role),
      where + ' record operations require a named collection');
    if (action === 'records') {
      assert(new Set(step.items).size === step.items.length, where + ' duplicate record');
      if (!step.items.length) {
        assert(step.empty && step.match === 'exact' && steps.some((s, j) =>
          s.action === 'records' && s.items.length && s.target.pageId === target.pageId &&
          sameLocator(s.target, target, locale) && steps.slice(Math.min(i, j) + 1, Math.max(i, j))
            .some(t => ['click', 'removeRecord'].includes(t.action))),
        where + ' empty requires exact membership, a message and a populated witness across an action');
      } else assert(!step.empty, where + ' empty text requires an empty collection');
      step.items = step.items.map(key => {
        const item = byId.get(key);
        assert(item, where + ' unknown record ' + key);
        keyOf(item, captures, steps, i, locale, where, used);
        seen.add(key);
        return structuredClone(item);
      });
      if (step.differBy) verifyDifference(step, captures, locale, where);
      continue;
    }
    const before = steps[i - 1];
    const item = before?.action === 'records' && before.target.id === target.id && before.items.find(r => r.id === record);
    assert(item, where + ' first identify this record in the same collection');
    if (action === 'removeRecord') verifyRemoval(step, before, steps[i + 1], where);
    else verifyOpen(step, item, steps.slice(i + 1), locale, where);
  }
  assert(records.every(r => seen.has(r.id)), id + ' unused record declaration');
  return used;
}
