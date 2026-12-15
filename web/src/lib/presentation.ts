import { t, currentLocale } from './locale';
import type { Market, Mode, Platform, Run, Stage, StageGraph } from './control';

export function verificationState(run: Run, verifyId: string, repairId: string) {
  const record = run.verification;
  const verify = run.stages?.[verifyId];
  const active = run.status === 'queued' || run.status === 'running';
  const repairing = run.currentStage === repairId && active;
  const activeVerification = run.currentStage === verifyId && active;
  const oldRecord = Boolean(record && (repairing || (activeVerification &&
    (run.status === 'queued' || (record.stageAttempt !== undefined && (verify?.attempt ?? 0) > record.stageAttempt) ||
      Date.parse(verify?.startedAt ?? '') > Date.parse(record.at ?? record.recordedAt ?? '')))));
  return { repairing, activeVerification, oldRecord };
}

export function marketLabel(market?: Market) {
  return market === 'tob' ? 'ToB' : market === 'toc' ? 'ToC' : market === 'mixed' ? 'ToB + ToC' : '';
}

export function modeLabel(mode: Mode) {
  return mode === 'incremental' ? t('增量迭代') : t('新建项目');
}

export function platformLabel(platforms: Platform[] = []) {
  return platforms.map(platform => platform === 'mobile' ? t('移动端') : 'Web').join(t('、'));
}

const formats = Object.fromEntries(['zh-CN', 'en'].map(locale => [locale, {
  day: new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' }),
  clock: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  full: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }),
}]));
const dateParts = new Map<string, { day: string; clock: string; full: string }>();

export function timestamp(value?: string | null) {
  const blank = { day: '—', clock: '', full: '' };
  if (!value) return blank;
  const locale = currentLocale();
  const key = locale + value;
  const cached = dateParts.get(key);
  if (cached) return cached;
  const date = new Date(value);
  if (Number.isNaN(+date)) return blank;
  const parts = { day: formats[locale].day.format(date), clock: formats[locale].clock.format(date), full: formats[locale].full.format(date) };
  if (dateParts.size >= 2048) dateParts.clear();
  dateParts.set(key, parts);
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
    if (!seen.has(id) && !(graph && run.stages?.[id]?.status === 'skipped')) ordered.push([stage]);
  }
  return ordered;
}
