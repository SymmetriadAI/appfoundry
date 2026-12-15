import { t, useLocale } from '../lib/locale';
import { memo, useCallback, useDeferredValue, useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Badge, Loading, Time, statusLabels } from '../components/Common';
import { Icon, type IconName } from '../components/Icon';
import { Button } from '../components/ui/button';
import type { RunStatus, RunSummary, Snapshot } from '../lib/control';
import { useMedia } from '../lib/useMedia';
import { RouteLink } from '../lib/navigation';
import { marketLabel, modeLabel, platformLabel, runHref } from '../lib/presentation';

export type Filters = { name: string; status: RunStatus | ''; limits: Record<string, number> };
const rowsPerGroup = 24;
const emptyLimits: Filters['limits'] = {};
export const emptyFilters: Filters = { name: '', status: '', limits: emptyLimits };
const groups: { id: string; label: string; icon: IconName; statuses: RunStatus[] }[] = [
  { id: 'pending', label: '待处理', icon: 'inbox', statuses: ['waiting', 'failed'] },
  { id: 'active', label: '进行中', icon: 'clock', statuses: ['running', 'queued'] },
  { id: 'past', label: '运行历史', icon: 'history', statuses: ['completed', 'cancelled'] },
];

const compactViewport = window.matchMedia('(width < 640px)');

function RunCells({ run, phase, compact }: { run: RunSummary; phase: string; compact: boolean }) {
  const audience = marketLabel(run.resolvedMarket ?? run.market);
  const Cell = compact ? 'div' : 'td';
  return <>
    <Cell>
      <RouteLink className="run-name" runId={run.id} href={runHref(run.id)} title={run.title}>
        <span>{run.title}</span><Icon name="chevron" />
      </RouteLink>
      <small className="meta">{modeLabel(run.mode)} · {platformLabel(run.platforms)}{audience && ' · ' + audience}</small>
    </Cell>
    <Cell><Badge status={run.status} directionReview={run.currentStage === 'design'}
      prototypeReview={run.currentStage === 'prototype'} requirementsReview={run.pendingRequirements} /></Cell>
    <Cell>{t(phase)}{run.assignedWorker?.online === false && ['queued', 'running'].includes(run.status) &&
      <small className="meta">{t("等待原执行器恢复")}</small>}</Cell>
    <Cell><Time value={run.updatedAt} split /></Cell>
  </>;
}

const RunRows = memo(function RunRows({ runs, snapshot, filters, showMore }: {
  runs: RunSummary[]; snapshot: Snapshot; filters: Filters; showMore: (group: string, limit: number) => void;
}) {
  useLocale();
  const compact = useMedia(compactViewport);
  const names = useMemo(() => new Map(snapshot.stages.map(stage => [stage.id, stage.label])), [snapshot.stages]);
  const query = filters.name.trim().toLocaleLowerCase();
  const active = Boolean(query || filters.status);
  const matches = runs.filter(run =>
    (!filters.status || filters.status === run.status) && run.title.toLocaleLowerCase().includes(query));
  if (!matches.length) return <p role="status" className="panel empty">{t("没有符合条件的运行")}</p>;

  return <div className="run-groups">{groups.map(({ id, label, icon, statuses }) => {
    const matchingGroup = matches.filter(run => statuses.includes(run.status));
    const limit = filters.limits[id] ?? rowsPerGroup;
    const rows = matchingGroup.slice(0, limit);
    const remaining = matchingGroup.length - rows.length;
    const phase = (run: RunSummary) => run.currentStage ? names.get(run.currentStage) ?? run.currentStage : '—';
    if (!rows.length && (id !== 'pending' || active)) return null;
    return <section key={id} className="run-group" data-group={id} aria-labelledby={`group-${id}`}>
      <div className="group-heading">
        <h2 id={`group-${id}`}><Icon name={icon} />{t(label)}</h2>
        {rows.length > 0 && <span className="count" aria-label={t("{0} 条运行", matchingGroup.length)}>{matchingGroup.length}</span>}
      </div>
      {rows.length === 0
        ? <p className="panel empty-row"><Icon name="check-circle" />{t("暂无待处理")}</p>
        : <div className="panel">{compact
          ? <ul className="run-list" aria-labelledby={`group-${id}`}>{rows.map(run => <li key={run.id}>
            <RunCells run={run} phase={phase(run)} compact />
          </li>)}</ul>
          : <table className="run-table" aria-labelledby={`group-${id}`}>
            <thead><tr>
              <th scope="col">{t("项目名称")}</th><th scope="col">{t("运行状态")}</th><th scope="col">{t("当前阶段")}</th><th scope="col">{t("更新时间")}</th>
            </tr></thead>
            <tbody>{rows.map(run => <tr key={run.id}><RunCells run={run} phase={phase(run)} compact={false} /></tr>)}</tbody>
          </table>}
          {remaining > 0 && <div className="more-runs">
            <Button variant="ghost" type="button" aria-label={t("显示更多{0}运行，剩余 {1} 条", t(label), remaining)} onClick={() => {
              const first = matchingGroup[rows.length];
              showMore(id, limit + rowsPerGroup);
              requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-run="${CSS.escape(first.id)}"]`)?.focus());
            }}>{t("显示更多运行 ")}<span className="meta">{t('（剩余 {0} 条）', remaining)}</span></Button>
          </div>}
        </div>}
    </section>;
  })}</div>;
});

export function Workbench({ snapshot, filters, setFilters, feedback, hasError, newAction }: {
  snapshot?: Snapshot; filters: Filters; setFilters: Dispatch<SetStateAction<Filters>>;
  feedback: ReactNode; hasError: boolean; newAction: ReactNode;
}) {
  const { name, status, limits } = filters;
  const filterCriteria = useMemo(() => ({ name, status }), [name, status]);
  const deferred = useDeferredValue(filterCriteria);
  const visibleFilters = useMemo(() => ({ ...deferred, limits }), [deferred, limits]);
  const showMore = useCallback((group: string, limit: number) => {
    setFilters(previous => ({ ...previous, limits: { ...previous.limits, [group]: limit } }));
  }, [setFilters]);
  const sorted = useMemo(() => [...(snapshot?.runs ?? [])].sort((a, b) => {
    const waitingFirst = Number(b.status === 'waiting') - Number(a.status === 'waiting');
    return waitingFirst || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id);
  }), [snapshot?.runs]);
  return <div className="workbench">
    <div className="page-heading"><h1 tabIndex={-1}>{t("运行工作台")}</h1>{newAction}</div>
    {feedback}
    {!snapshot && !hasError && <Loading>{t("正在读取运行")}</Loading>}
    {snapshot && (sorted.length === 0
      ? <div className="panel empty"><Icon name="inbox" /><h2>{t("还没有运行")}</h2></div>
      : <>
        <div className="filterbar" role="search" aria-label={t("筛选运行")}>
          <div className="field">
            <label htmlFor="run-search">{t("搜索项目名称")}</label>
            <div className="search-field"><Icon name="search" /><input id="run-search" type="search" placeholder={t("输入项目名称")}
              value={filters.name} onChange={event => setFilters({ ...filters, name: event.target.value, limits: emptyLimits })} /></div>
          </div>
          <div className="field">
            <label htmlFor="run-status">{t("运行状态")}</label>
            <select id="run-status" value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value as Filters['status'], limits: emptyLimits })}>
              <option value="">{t("全部状态")}</option>
              {groups.flatMap(group => group.statuses).map(status => <option key={status} value={status}>{t(statusLabels[status][0])}</option>)}
            </select>
          </div>
          {(filters.name || filters.status) && <Button type="button" variant="ghost" onClick={() => {
            document.getElementById('run-search')?.focus();
            setFilters(emptyFilters);
          }}>{t("清除筛选")}</Button>}
        </div>
        <RunRows runs={sorted} snapshot={snapshot} filters={visibleFilters} showMore={showMore} />
      </>)}
  </div>;
}
