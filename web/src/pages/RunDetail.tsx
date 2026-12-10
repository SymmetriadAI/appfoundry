import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BackLink, Badge, Copy, Disclosure, Loading, Notice, Time, statusLabels } from '../components/Common';
import { Evidence, latestVerificationReport, type EvidenceRequest, type EvidenceTab } from '../components/Evidence';
import { Icon } from '../components/Icon';
import { invalidModel, ModelFields, modelOverrides } from '../components/ModelFields';
import { Button } from '../components/ui/button';
import type { ControlClient, Model, Models, Mutation, Run, Snapshot, Stage } from '../lib/control';
import { useMedia } from '../lib/useMedia';
import { modeLabel, platformLabel, runHref, stageGroups } from '../lib/presentation';

export type AnswerDraft = { round: string; answers: Record<string, string> };
type PendingAction = Mutation['action'] | 'another-operation';
const emptyCatalog: Stage[] = [];
const compactDetail = window.matchMedia('(width < 1024px)');

function Answers({ run, draft, remember, mutate, busy }: {
  run: Run; draft?: AnswerDraft; remember: (draft: AnswerDraft) => void;
  mutate: (request: Mutation) => Promise<Run | undefined>; busy?: PendingAction;
}) {
  const questions = run.questions ?? [];
  const roundIndex = run.conversation?.length ?? 0;
  const round = JSON.stringify([roundIndex, questions.map(q => [q.id, q.text])]);
  const answers = draft?.round === round ? draft.answers : {};
  const [errors, setErrors] = useState<{ round: string; ids: string[] }>();
  const invalid = errors?.round === round ? errors.ids : [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = questions.map(question => ({ id: question.id, answer: (answers[question.id] ?? '').trim() }));
    const missing = values.filter(value => !value.answer || value.answer.length > 6000 || value.answer.includes('\0')).map(value => value.id);
    setErrors({ round, ids: missing });
    if (missing.length) {
      event.currentTarget.querySelectorAll('textarea')[questions.findIndex(question => question.id === missing[0])]?.focus();
      return;
    }
    void mutate({ action: 'answer', runId: run.id, expectedRound: roundIndex, answers: values });
  }

  return <section className="panel follow-up" data-tone="warning" aria-labelledby="answer-heading">
    <div className="follow-up-heading"><Icon name="pause" /><h2 id="answer-heading" tabIndex={-1}>需要你确认</h2></div>
    {!questions.length ? <p className="meta">当前没有可提交的问题。</p> :
      <form onSubmit={submit} noValidate aria-busy={busy === 'answer'}>
        <div className="form-fields">{questions.map((question, index) => {
          const error = invalid.includes(question.id);
          return <div className="field" key={question.id}>
            <label htmlFor={`answer-${index}`}>{question.text}</label>
            <textarea readOnly={busy === 'answer'} id={`answer-${index}`} value={answers[question.id] ?? ''} required maxLength={6000}
              aria-invalid={error} aria-describedby={error ? `answer-error-${index}` : undefined}
              onChange={event => {
                remember({ round, answers: { ...answers, [question.id]: event.target.value } });
                if (error) setErrors({ round, ids: invalid.filter(id => id !== question.id) });
              }} />
            {error && <small id={`answer-error-${index}`} className="field-error" role="alert">请输入 1–6000 个字符的回答。</small>}
          </div>;
        })}</div>
        <div className="actions"><Button type="submit" disabled={!!busy}>{busy === 'answer' ? '正在提交' : '提交回答并继续'}<Icon name="arrow" /></Button></div>
      </form>}
  </section>;
}

function RunInfo({ run }: { run: Run }) {
  const fields = [
    ['工作区路径', run.workspace],
    ['仓库路径', run.repoPath !== run.workspace ? run.repoPath : undefined],
    ['基线提交', run.baseCommit],
    ['Git 检查点', run.checkpoint],
    ['交付提交', run.deliveryCommit],
  ] as const;
  return <Disclosure className="panel run-info" title="运行信息" icon="info">
    <div className="context">
      {run.idea && <p className="idea evidence-prose">{run.idea}</p>}
      {fields.some(([, value]) => value) && <dl>{fields.map(([label, value]) => value && <div key={label}>
        <dt>{label}</dt><dd className="context-value"><code>{value}</code><Copy label={label} value={value} /></dd>
      </div>)}</dl>}
      {(run.conversation ?? []).flatMap((round, index) => round.questions.flatMap(question => {
        const answer = round.answers.find(item => item.id === question.id);
        return answer ? [<div className="qa" key={`${index}-${question.id}`}><strong>{question.text}</strong>
          <p className="evidence-prose">{answer.answer}</p></div>] : [];
      }))}
      {!run.conversation?.length && run.answers?.length ? run.answers.map(answer =>
        <p key={answer.id} className="evidence-prose">{answer.answer}</p>) : null}
    </div>
  </Disclosure>;
}

function StageRail({ groups, run, current, selected, stageListOpen, select, toggle, progress }: {
  groups: Stage[][]; run: Run; current: Stage; selected: string; stageListOpen: boolean;
  select: (id: string) => void; toggle: () => void; progress: ReactNode;
}) {
  function item(stage: Stage) {
    const status = run.stages?.[stage.id]?.status ?? 'pending';
    const [label, tone, icon] = statusLabels[status] ?? statusLabels.pending;
    const executing = status === 'running' || status === 'waiting' ||
      (stage.id === current.id && run.status === 'queued');
    const viewing = selected === stage.id;
    return <li key={stage.id}>
      <button type="button" data-stage={stage.id} className="stage-link" aria-pressed={viewing} data-tone={tone} onClick={() => select(stage.id)}>
        <span className="stage-sign"><Icon name={icon} /></span>
        <span className="stage-label"><span className="stage-name">{stage.label}</span>
          {executing && <small>{status === 'running' ? '当前执行' : '当前阶段'}</small>}
          {viewing && <small>正在查看</small>}
        </span>
        <span className="stage-status">{label}</span>
      </button>
    </li>;
  }

  return <section className="panel stage-rail" aria-label="阶段轨迹" data-open={stageListOpen}>
    <div className="rail-heading"><h2>阶段轨迹</h2>{progress}</div>
    <div className="compact-progress">
      <div><span className="progress-label meta">当前阶段</span>
        <div className="progress-stage"><strong>{current.label}</strong><Badge status={run.stages?.[current.id]?.status ?? 'pending'} /></div>
      </div>
      <Button variant="ghost" type="button" id="stage-toggle" aria-expanded={stageListOpen} aria-controls="stage-list" onClick={toggle}>
        {stageListOpen ? '收起阶段' : '查看阶段'}<Icon name="down" className="toggle" />
      </Button>
    </div>
    <ol className="stage-list" id="stage-list">
      {groups.map(group => group.length === 1 ? item(group[0]) :
        <li className="parallel" key={group.map(stage => stage.id).join(':')}>
          <div className="parallel-title"><Icon name="branch" />并行实现</div><ul>{group.map(item)}</ul>
        </li>)}
    </ol>
  </section>;
}

function sameModel(a?: Model, b?: Model) {
  return a?.model === b?.model && a?.effort === b?.effort;
}

function StageModels({ run, snapshot, mutate, busy }: {
  run: Run; snapshot: Snapshot; mutate: (request: Mutation) => Promise<Run | undefined>; busy?: PendingAction;
}) {
  const [edits, setEdits] = useState<Record<string, { base?: Model; value: Partial<Model> }>>({});
  const [invalid, setInvalid] = useState<string>();
  const values = { ...run.models, ...Object.fromEntries(Object.entries(edits).map(([id, edit]) => [id, edit.value])) };
  const desired = modelOverrides(values, snapshot.defaultModel);
  const models: Models = {};
  const expectedModels: Models = {};
  const conflicts: string[] = [];
  for (const [id, { base }] of Object.entries(edits)) {
    if (sameModel(base, desired[id])) continue;
    if (base) expectedModels[id] = base;
    if (desired[id]) models[id] = desired[id];
    if (!sameModel(run.models?.[id], base) && !sameModel(run.models?.[id], desired[id])) conflicts.push(id);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (conflicts.length || busy) return;
    const stage = invalidModel(models);
    setInvalid(stage);
    if (stage) {
      const field = snapshot.stages.findIndex(item => item.id === stage);
      event.currentTarget.querySelectorAll('input')[field]?.focus();
      return;
    }
    void mutate({ action: 'models', runId: run.id, changes: models, expectedModels }).then(result => {
      if (result) setEdits({});
    });
  }

  return <Disclosure className="panel run-models" title="阶段模型" icon="sliders">
    <form onSubmit={submit} aria-busy={busy === 'models'}>
      <p className="meta model-note">配置应用于尚未开始的执行。</p>
      <fieldset disabled={busy === 'models'}>
        <ModelFields stages={snapshot.stages} defaults={snapshot.defaultModel} values={values}
          onChange={(id, value) => {
            setEdits(current => ({ ...current, [id]: { base: current[id] ? current[id].base : run.models?.[id], value } }));
            setInvalid(undefined);
          }} invalid={invalid} />
      </fieldset>
      {conflicts.length > 0 && <div className="actions">
        <p role="alert">其他页面已更新{snapshot.stages.filter(stage => conflicts.includes(stage.id)).map(stage => stage.label).join('、')}的模型设置。</p>
        <Button type="button" variant="outline" onClick={() => setEdits(current =>
          Object.fromEntries(Object.entries(current).filter(([id]) => !conflicts.includes(id))))}>载入冲突阶段的最新设置</Button>
      </div>}
      <div className="actions"><Button variant="outline" type="submit" disabled={!!busy || conflicts.length > 0}>{busy === 'models' ? '正在保存' : '保存模型配置'}</Button></div>
    </form>
  </Disclosure>;
}

function currentFailureReport(run: Run, verifyId: string) {
  const report = run.verification;
  const stage = run.stages?.[verifyId];
  if (run.currentStage !== verifyId || stage?.status !== 'failed' || report?.passed !== false) return undefined;
  if (report.stageAttempt !== undefined) return report.stageAttempt === stage.attempt ? report : undefined;
  const startedAt = Date.parse(stage?.startedAt ?? '');
  const finishedAt = Date.parse(report.at ?? report.recordedAt ?? '');
  return Number.isFinite(startedAt) && Number.isFinite(finishedAt) && finishedAt < startedAt ? undefined : report;
}

function RunFailure({ run, labels, verifyId, onReport, mutate, busy }: {
  run: Run; labels: Map<string, string>; verifyId: string; onReport: (id: string) => void;
  mutate: (request: Mutation) => Promise<Run | undefined>; busy?: PendingAction;
}) {
  const record = currentFailureReport(run, verifyId);
  const report = latestVerificationReport(run, verifyId);
  const attempt = run.stages?.[verifyId]?.attempt;
  const isVerification = run.currentStage === verifyId;
  const expectedVerifyAttempt = isVerification && typeof attempt === 'number' && Number.isSafeInteger(attempt) && attempt > 0
    ? attempt : undefined;
  const { repairCount, maxRepairs } = run;
  const hasBudget = typeof repairCount === 'number' && Number.isSafeInteger(repairCount) &&
    typeof maxRepairs === 'number' && Number.isSafeInteger(maxRepairs);
  const exhausted = hasBudget && repairCount >= maxRepairs;
  const canContinue = !!record && !record.infrastructure && exhausted && Number.isSafeInteger(repairCount + 1) &&
    expectedVerifyAttempt !== undefined;
  const stageName = labels.get(run.currentStage ?? '');
  const findings = record?.review?.findings ?? [];
  const commands = record?.evidence ?? [];
  const failedCommands = commands.filter(item => !item.passed);
  const issues = findings.length
    ? findings.map(({ criterionId, message }) => ({ id: criterionId, text: message }))
    : failedCommands.map(({ id, exitCode }) => ({ id, text: <>
      <span>{id}</span>{typeof exitCode === 'number' && <span className="meta"> · 退出码 {exitCode}</span>}
    </> }));
  const diagnostic = run.error || record?.summary;
  const issueLabel = findings.length ? '验收阻塞项' : '失败命令';
  const showReverify = canContinue || record?.infrastructure === true || (isVerification && !record);

  return <section className="panel follow-up failure-panel" data-tone="danger" aria-labelledby="failure-heading" aria-busy={busy === 'retry'}>
    <div className="follow-up-heading"><Icon name="alert" />
      <h2 id="failure-heading">{stageName ? `${stageName}失败` : '运行失败'}</h2>
    </div>
    {isVerification && <ul className="failure-facts">
      {findings.length > 0 && <li><strong>{findings.length} 项阻塞</strong></li>}
      {failedCommands.length > 0 && <li><strong>{failedCommands.length} 条命令失败</strong></li>}
      {commands.length > 0 && <li>{commands.length - failedCommands.length}/{commands.length} 条命令通过</li>}
      {record?.infrastructure && <li>执行环境异常</li>}
      {hasBudget && <li>{exhausted ? '修复额度已用完' : '已用修复轮数'} · {repairCount}/{maxRepairs}</li>}
    </ul>}
    {issues.length > 0 ? <ul className="failure-issues" aria-label={issueLabel}>
      {issues.slice(0, 2).map(({ id, text }, index) =>
        <li key={`${id}:${index}`}><p className="failure-excerpt">{text}</p></li>)}
    </ul> : diagnostic && <p className="failure-diagnostic evidence-prose failure-excerpt">{diagnostic}</p>}
    <div className="actions">
      {canContinue && <Button type="button" disabled={!!busy} onClick={() => void mutate({
        action: 'retry', runId: run.id, continueRepair: true, expectedVerifyAttempt,
      })}>
        <Icon name="retry" />增加 1 轮并继续修复
      </Button>}
      <Button type="button" variant={canContinue ? 'outline' : 'default'} disabled={!!busy}
        onClick={() => void mutate({ action: 'retry', runId: run.id, ...(expectedVerifyAttempt && { expectedVerifyAttempt }) })}>
        {!canContinue && <Icon name="retry" />}
        {busy === 'retry' && !canContinue ? '正在重试' : showReverify ? '重新验收' : '重试'}
      </Button>
      {report && <Button type="button" variant="ghost" onClick={() => onReport(report.id)}>
        {isVerification && !record ? '查看上次验收报告' : '查看最新验收报告'}<Icon name="chevron" />
      </Button>}
    </div>
    {(!report || !record) && (issues.length > 0 || diagnostic) && <Disclosure className="failure-details" title="查看完整诊断" icon="file">
      {issues.length > 0 ? <ul className="failure-issues" aria-label={`完整${issueLabel}`}>
        {issues.map(({ id, text }, index) => <li key={`${id}:${index}`}>{text}</li>)}
      </ul> : <p className="failure-diagnostic evidence-prose">{diagnostic}</p>}
    </Disclosure>}
  </section>;
}

export function RunDetail({ run, snapshot, hasError, feedback, client, draft, remember, mutate, busy }: {
  run?: Run; snapshot?: Snapshot; hasError: boolean; feedback: ReactNode; client: ControlClient;
  draft?: AnswerDraft; remember: (draft: AnswerDraft) => void; mutate: (request: Mutation) => Promise<Run | undefined>; busy?: PendingAction;
}) {
  const compact = useMedia(compactDetail);
  const [selected, setSelected] = useState<string>();
  const [tab, setTab] = useState<EvidenceTab>('artifacts');
  const [requestedReport, setRequestedReport] = useState<EvidenceRequest>();
  const [stageListOpen, setStageListOpen] = useState(false);
  const [focusTarget, setFocusTarget] = useState<'stage' | 'evidence'>();
  const [roundNotice, setRoundNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogForFailed = useRef(false);
  const dialogTrigger = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement>(null);
  const catalog = snapshot?.stages ?? emptyCatalog;
  const graph = snapshot?.stageGraph;
  const verifyId = graph?.onVerificationFailure?.next ?? 'verify';
  const groups = useMemo(() => run ? stageGroups(run, catalog, graph) : [], [run, catalog, graph]);
  const stages = useMemo(() => groups.flat(), [groups]);
  const applicableGroups = groups.map(group => group.filter(item => run?.stages?.[item.id]?.status !== 'skipped'))
    .filter(group => group.length);
  const completedGroups = applicableGroups.filter(group => group.every(item => run?.stages?.[item.id]?.status === 'succeeded')).length;
  const labels = useMemo(() => new Map(stages.map(stage => [stage.id, stage.label])), [stages]);
  const current = stages.find(stage => stage.id === run?.currentStage) ??
    stages.find(stage => !['succeeded', 'skipped'].includes(run?.stages?.[stage.id]?.status ?? '')) ?? stages.at(-1);
  const stage = stages.find(item => item.id === selected) ?? current;
  const cancelable = run && !run.finalizingDelivery && ['queued', 'running', 'waiting', 'failed'].includes(run.status);
  const endFailed = run?.status === 'failed';
  const editableModels = run && !['completed', 'cancelled'].includes(run.status);
  const waiting = run?.status === 'waiting';
  const progressText = run ? statusLabels[run.status]?.[0] : undefined;

  useLayoutEffect(() => {
    function track(event: FocusEvent) {
      lastFocused.current = detail.current?.contains(event.target as Node) ? event.target as HTMLElement : null;
    }
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);

  useLayoutEffect(() => {
    if (dialog.current?.open && (!cancelable || dialogForFailed.current !== endFailed)) dialog.current.close();
    const previous = lastFocused.current;
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      const target = previous.closest('.evidence') ? '#evidence-title' : 'h1';
      detail.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    }
  });

  useLayoutEffect(() => {
    if (!focusTarget) return;
    const selector = focusTarget === 'stage' ? '[data-stage][aria-pressed="true"]' : '#evidence-title';
    detail.current?.querySelector<HTMLElement>(selector)?.focus();
  }, [focusTarget, stageListOpen]);

  const currentRound = waiting ? JSON.stringify([run?.conversation?.length ?? 0, run?.questions ?? []]) : '';
  const lastRound = useRef('');
  // The region changes only when a previously visible round is replaced or closed.
  useLayoutEffect(() => {
    const previous = lastRound.current;
    lastRound.current = currentRound;
    if (previous && previous !== currentRound) {
      queueMicrotask(() => setRoundNotice(currentRound ? '待回答的问题已更新。' : '本轮问题已结束。'));
    }
  }, [currentRound]);

  function selectStage(id: string) {
    if (id !== stage?.id) setRequestedReport(undefined);
    setSelected(id);
    if (compact) {
      setStageListOpen(false);
      setFocusTarget('evidence');
    } else setFocusTarget(undefined);
  }

  function showStages() {
    setRequestedReport(undefined);
    setStageListOpen(true);
    setFocusTarget('stage');
    if (stageListOpen) detail.current?.querySelector<HTMLElement>('[data-stage][aria-pressed="true"]')?.focus();
  }

  function showReport(artifactId: string) {
    setSelected(verifyId);
    setStageListOpen(false);
    setTab('artifacts');
    setFocusTarget(undefined);
    setRequestedReport({ artifactId });
  }

  return <div className="detail" ref={detail}>
    <BackLink />
    <div className="run-heading">
      <div className="run-heading-main">
        <div className="title-line"><h1 tabIndex={-1}>{run?.title ?? '运行详情'}</h1>{run && <Badge status={run.status} />}</div>
        {run && <p className="run-meta meta"><span>{modeLabel(run.mode)}</span><span>{platformLabel(run.platforms)}</span>
          <span>创建于 <Time value={run.createdAt} /></span></p>}
      </div>
      {run && <div className="actions">
        <Copy label="运行链接" value={new URL(runHref(run.id), location.origin).href} icon="link" />
        {cancelable && <Button ref={dialogTrigger} type="button" variant="outline" disabled={!!busy}
          onClick={() => { dialogForFailed.current = endFailed; dialog.current?.showModal(); }}>{busy === 'cancel' ? '正在取消' : endFailed ? '结束此运行' : '取消运行'}</Button>}
      </div>}
    </div>
    {feedback}
    {!run && !hasError && <Loading>正在读取运行</Loading>}
    {run && <>
      <div role="status" className="sr-only">{progressText} {roundNotice}</div>
      {waiting && <Answers run={run} draft={draft} remember={remember} mutate={mutate} busy={busy} />}
      {run.status === 'failed' && <RunFailure run={run} labels={labels} verifyId={verifyId}
        onReport={showReport} mutate={mutate} busy={busy} />}
      <RunInfo run={run} />
      {stage && current ? <div className="run-grid">
        <StageRail groups={groups} run={run} current={current} selected={stage.id} stageListOpen={stageListOpen} select={selectStage}
          toggle={() => { setRequestedReport(undefined); setFocusTarget(undefined); setStageListOpen(!stageListOpen); }}
          progress={<span className="meta">{completedGroups}/{applicableGroups.length} 已完成</span>} />
        {(!compact || !stageListOpen) && <Evidence run={run} stage={stage} labels={labels} defaults={snapshot?.defaultModel} client={client} tab={tab}
          changeTab={value => { setRequestedReport(undefined); setTab(value); }} pinStage={() => setSelected(stage.id)}
          verifyId={verifyId} repairId={graph?.onVerificationFailure?.stage ?? 'debug'} showStages={showStages} requestedReport={requestedReport} />}
      </div> : <Notice title="暂无阶段证据" tone="neutral" />}
      {editableModels && snapshot && <StageModels run={run} snapshot={snapshot} mutate={mutate} busy={busy} />}
      <dialog className="cancel-dialog" ref={dialog} aria-labelledby="cancel-title" aria-describedby="cancel-description"
        onKeyDown={event => {
          if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
          const actions = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
          const first = actions.item(0);
          const last = actions.item(actions.length - 1);
          const boundary = event.shiftKey ? first : last;
          const destination = event.shiftKey ? last : first;
          if (!destination || event.target !== boundary) return;
          event.preventDefault();
          destination.focus();
        }}
        onClose={() => {
          if (dialogTrigger.current) dialogTrigger.current.focus();
          else detail.current?.querySelector('h1')?.focus();
        }}>
        <h2 id="cancel-title">{endFailed ? '结束此运行？' : '取消这次运行？'}</h2>
        <p id="cancel-description">{endFailed ? '运行将移入历史，已有产物和失败记录仍可查看。' : '执行会停止，已发布的产物仍可查看。'}</p>
        <div className="actions">
          <Button type="button" variant="outline" onClick={() => dialog.current?.close()} data-safe-action>{endFailed ? '保留待处理' : '继续运行'}</Button>
          <Button type="button" variant="destructive" onClick={() => {
            dialog.current?.close();
            void mutate({ action: 'cancel', runId: run.id, ...(endFailed && { expectedStatus: 'failed' }) });
          }}>{endFailed ? '结束此运行' : '取消运行'}</Button>
        </div>
      </dialog>
    </>}
  </div>;
}
