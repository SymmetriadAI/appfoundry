import type { Mode, Platform, Run, Stage, StageGraph } from './control';

export function modeLabel(mode: Mode) {
  return mode === 'incremental' ? '增量迭代' : '新建项目';
}

export function platformLabel(platforms: Platform[] = []) {
  return platforms.map(platform => platform === 'mobile' ? '移动端' : 'Web').join('、');
}

const dayFormat = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fullFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const dateParts = new Map<string, { day: string; clock: string; full: string }>();

export function timestamp(value?: string | null) {
  const blank = { day: '—', clock: '', full: '' };
  if (!value) return blank;
  const cached = dateParts.get(value);
  if (cached) return cached;
  const date = new Date(value);
  if (Number.isNaN(+date)) return blank;
  const parts = { day: dayFormat.format(date), clock: clockFormat.format(date), full: fullFormat.format(date) };
  if (dateParts.size >= 2048) dateParts.clear();
  dateParts.set(value, parts);
  return parts;
}

export function runHref(id: string) {
  return `/?${new URLSearchParams({ run: id })}`;
}

export function stageGroups(run: Run, stages: Stage[], graph?: StageGraph): Stage[][] {
  const stagesById = new Map(stages.map(stage => [stage.id, stage]));
  const recordedIds = [
    ...Object.keys(run.stages ?? {}), run.currentStage,
    ...(run.artifacts ?? []).map(file => file.stage), ...(run.events ?? []).map(event => event.stage),
  ];
  for (const id of recordedIds) {
    if (id && !stagesById.has(id)) stagesById.set(id, { id, label: id });
  }
  const remaining = new Map(graph?.stages.map(node => [node.id, node]));
  const ordered: Stage[][] = [];
  const seen = new Set<string>();
  while (remaining.size) {
    const ready = [...remaining.values()].filter(node => node.requires.every(id => seen.has(id)));
    if (!ready.length) break;
    const group = ready.flatMap(({ id }) => {
      remaining.delete(id);
      seen.add(id);
      return stagesById.get(id) ?? [];
    });
    if (group.length) ordered.push(group);
    const repair = graph?.onVerificationFailure;
    if (repair && ready.some(node => node.id === repair.next)) {
      const stage = stagesById.get(repair.stage);
      if (stage && !seen.has(stage.id)) {
        ordered.push([stage]);
        remaining.delete(stage.id);
        seen.add(stage.id);
      }
    }
  }
  for (const [id, stage] of stagesById) {
    if (!seen.has(id)) ordered.push([stage]);
  }
  return ordered;
}
