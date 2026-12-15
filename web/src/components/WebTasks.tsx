import type { Artifact, ControlClient, Run, TaskReplay } from '../lib/control';
import { t } from '../lib/locale';
import { verificationState } from '../lib/presentation';
import { Disclosure } from './Common';
import { Artifacts } from './Evidence';

const roleNames = { narrative: '叙事与转化', explore: '浏览与探索', operate: '操作与决策' };
const views = { first: '方案 A', second: '方案 B', final: '入选复验' };
const audiences = { toc: '个人用户', tob: '企业用户', auto: '受众待定' };
const strategies = { visual: '视觉选型', interaction: '交互选型', preserve: '沿用已有设计' };
const phases = { session: '独立会话未就绪', initial: '初始状态核对失败', records: '存储记录核对失败', cleanup: '会话清理失败' };

function taskResult(results: TaskReplay[], complete: boolean) {
  const failures = results.filter(entry => !entry.passed);
  const both = [1440, 390].every(width => results.some(entry => entry.width === width));
  if (failures.length) return { tone: 'danger', text: failures.map(entry => {
    const reason = entry.phase && entry.phase !== 'operation' ? t(phases[entry.phase]) :
      entry.step ? t('第 {0} 步', entry.step) : t('初始检查');
    return t('{0} px 未通过 · {1}', entry.width, entry.reordered ? t('调整记录顺序后 · {0}', reason) : reason);
  }).join(t('、')) };
  if (!both || !complete || results.length !== 2) return { tone: 'warning', text: t('证据不完整') };
  if (results.every(r => r.records && r.reordered)) return { tone: 'success', text: t('两种宽度通过 · 已核对两种记录顺序') };
  return { tone: 'success', text: t(results.every(r => r.records) ?
    '两种宽度通过 · 已核对存储记录' : '两种宽度通过') };
}

export function WebTasks({ run, client, verifyId, repairId }: {
  run: Run; client: ControlClient; verifyId: string; repairId: string;
}) {
  const plan = run.webTasks;
  if (!plan?.tasks.length) return null;
  const { oldRecord } = verificationState(run, verifyId, repairId);
  const check = run.verification?.evidence?.find(entry => entry.kind === 'web-task');
  const images = new Map(run.artifacts?.filter(file => !file.draft && file.stage === 'prototype' && file.kind === 'image'
    && file.stageAttempt === plan.prototypeAttempt).map(file => [file.path, file]));
  const { repair } = plan;
  const attempt = repair?.attempts.at(-1);
  const scenarios = attempt?.scenarios;
  const changes = run.verification?.webRevision?.pages.filter(page => page.changed) ?? [];
  const failed = new Set(check?.tasks?.filter(row => !row.passed).map(row => row.id));
  return <Disclosure className="panel web-tasks" icon="branch" title={t('Web 任务与方案')}
    extra={<span className="meta" data-pending={failed.size > 0}>{failed.size ?
      t(oldRecord ? '上轮 {0} 项未通过' : '{0} 项回放未通过', failed.size) : t('{0} 项任务', plan.tasks.length)}</span>}>
    {repair && <section className="task-repair">
      <strong>{t('最近一次修复')}</strong>
      <span>{t(repair.affected.global ? '覆盖全部任务' : '涉及 {0} 项任务', repair.affected.taskIds.length)}
        {' · '}{repair.affected.taskIds.join(t('、'))}</span>
      {!!repair.affected.resources.length && <span className="meta">{t('关联数据对象')} · {repair.affected.resources.join(t('、'))}</span>}
      {scenarios && <span className="meta">{t('浏览器场景通过 {0}/{1} 项', scenarios.passed.length,
        scenarios.passed.length + scenarios.failed.length + scenarios.missing.length)}</span>}
      {attempt && <span className="meta">{t(attempt.complete ? '局部复查通过' : attempt.infrastructure ?
        '局部复查环境不可用' : '局部复查未通过')}{' · '}{t('交付以完整验收为准')}</span>}
    </section>}
    {plan.groups.map(group => {
      const comparison = plan.comparisons?.find(entry => entry.id === group.id);
      const totals = comparison?.mode === 'replay' ? undefined : comparison?.totals;
      const sheets = comparison?.sheets.flatMap((sheet): Artifact[] => {
        const image = images.get(sheet.path);
        return image ? [{ ...image, label: t(views[sheet.view]) + ' · ' + sheet.id + ' · ' + sheet.width + ' px' }] : [];
      }) ?? [];
      return <article key={group.id}>
        {plan.tasks.filter(task => group.taskIds.includes(task.id)).map(task => {
          const trial = plan.trialIds?.includes(task.id);
          const results = check?.tasks?.filter(row => row.id === task.id) ?? [];
          const result = trial && check ? taskResult(results, check.passed || failed.size > 0) : undefined;
          return <section key={task.id}>
            <div className="requirement-title">
              <h3>{task.goal}</h3>
              {result ? <span className="badge" data-tone={oldRecord ? 'neutral' : result.tone}>
                {t(oldRecord ? '上次验收' : '正式回放')} · {result.text}</span> :
                <span className="meta">{t(!plan.trialIds ? '等待页面规划' : !trial ? '未单独安排回放' :
                  run.verification ? '暂无正式回放结果' : '待正式回放')}</span>}
            </div>
            <p className="meta"><code>{task.id}</code> · {task.actor} · {task.roles.map(role => t(roleNames[role])).join(' / ')}</p>
            {task.market && task.exploration && <p className="meta">{t(audiences[task.market])} · {t(strategies[task.exploration])}</p>}
            {!!task.pageIds.length && <p className="meta">{t('关联页面')} · {task.pageIds.join(t('、'))}</p>}
          </section>;
        })}
        {comparison && <section className="task-decision">
          <h4>{t('第 {0} 次尝试', plan.prototypeAttempt ?? 1)} · {comparison.mode === 'replay' ?
            t('视觉方案任务复验') : t('入选{0}', t(views[comparison.winner]))}</h4>
          {comparison.mode !== 'replay' && <>
            {totals && <p className="meta">{(['first', 'second'] as const).map(key =>
              t(views[key]) + ' ' + (totals[key].eligible ? totals[key].score + '/5' : t('未达标'))).join(' · ')}</p>}
            <p>{comparison.comparison}</p>
            {comparison.signature && <p>{t('保留的设计特征')} · {comparison.signature}</p>}
          </>}
          {!!sheets.length && <details>
            <summary>{t(comparison.mode === 'replay' ? '查看复验截图（{0} 张）' : '对比任务截图（{0} 张）', sheets.length)}</summary>
            <p className="meta">{t('每张图从上到下依次为开始、操作中和结果。')}</p>
            <Artifacts files={sheets} client={client} runId={run.id} />
          </details>}
        </section>}
        {changes.filter(page => page.owner === group.id).map(page => {
          const review = run.verification?.review?.revisionReview?.find(item => item.id === page.id);
          return <details key={page.id} className="task-change">
            <summary>{oldRecord && t('上次验收') + ' · '}{t('实现有改动')} · {page.id} · {t(!review ?
              '待复核' : review.blocker ? '需要修复' : '复核无阻塞')}</summary>
            <code>{page.file}</code>
            {review && <><p>{t('桌面布局')} · {review.desktop}</p><p>{t('窄屏布局')} · {review.narrow}</p>
              <p>{t('实际操作')} · {review.behavior}</p></>}
          </details>;
        })}
      </article>;
    })}
  </Disclosure>;
}
