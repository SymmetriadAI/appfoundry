import { t } from '../lib/locale';
import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BackLink, Badge, Copy, Disclosure, Loading, Notice, Time, statusLabels } from '../components/Common';
import { Artifacts, Evidence, latestVerificationReport, type EvidenceRequest, type EvidenceTab } from '../components/Evidence';
import { Icon } from '../components/Icon';
import { Requirements } from '../components/Requirements';
import { DirectionReview } from '../components/DirectionReview';
import { WebTasks } from '../components/WebTasks';
import { invalidModel, ModelFields, modelOverrides } from '../components/ModelFields';
import { Button } from '../components/ui/button';
import type { ControlClient, Model, Models, Mutation, Run, Snapshot, Stage } from '../lib/control';
import { useMedia } from '../lib/useMedia';
import { marketLabel, modeLabel, platformLabel, runHref, stageGroups } from '../lib/presentation';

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
    <div className="follow-up-heading"><Icon name="pause" /><h2 id="answer-heading" tabIndex={-1}>{t("需要你确认")}</h2></div>
    {!questions.length ? <p className="meta">{t("当前没有可提交的问题。")}</p> :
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
            {error && <small id={`answer-error-${index}`} className="field-error" role="alert">{t("请输入 1–6000 个字符的回答。")}</small>}
          </div>;
        })}</div>
        <div className="actions"><Button type="submit" disabled={!!busy}>{busy === 'answer' ? t('正在提交') : t('提交回答并继续')}<Icon name="arrow" /></Button></div>
      </form>}
  </section>;
}

function SpecificationReview({ run, feedback, scopeItem, remember, busy, mutate }: {
  run: Run; feedback: string; scopeItem: string; remember: (value: string, topic: string) => void; busy?: PendingAction;
  mutate: (request: Mutation) => Promise<Run | undefined>;
}) {
  const review = run.requirementsReview!;
  const { ledger, digest, revision } = review;
  const rows = run.requirements?.rows ?? [];
  const exceptions = ledger.filter(item => !item.targets);
  const request = { action: 'review_requirements', runId: run.id, expectedDigest: digest } as const;
  return <section className="panel follow-up spec-review" data-tone="warning" aria-labelledby="spec-heading" aria-busy={busy === 'review_requirements'}>
    <div className="follow-up-heading"><Icon name="pause" /><h2 id="spec-heading">{t('确认第 {0} 版需求规格', revision)}</h2></div>
    <p className="meta">{t('已核对 {0} 条来源，推导 {1} 个场景', ledger.length, rows.reduce((sum, row) => sum + (row.scenarioCount ?? 0), 0))}
      {' · '}<code>{digest.slice(0, 12)}</code></p>
    <p className="evidence-prose">{review.productMarkdown}</p>
    {!!review.changed?.length && <p className="scope-exceptions">{t('本版变更的决策或依据')} · <code>{review.changed.join(' · ')}</code></p>}
    {!!exceptions.length && <section className="scope-exceptions"><h3>{t('已排除或被替代的要求')}</h3>
      {exceptions.map(item => <p key={item.id}>{item.text} · {item.excluded || t('由 {0} 替代', item.supersededBy ?? '')}</p>)}
    </section>}
    {run.requirements && <Requirements run={run} report={run.requirements} />}
    <details><summary>{t('逐条核对来源')}</summary>
      <ol>{ledger.map(item => <li key={item.id}>
        <code>{item.id}</code><div>{item.question && <p className="meta">{item.question}</p>}{item.text}
          <p className="meta">{item.targets?.join(' · ') || item.excluded || t('由 {0} 替代', item.supersededBy ?? '')}</p></div>
      </li>)}</ol>
    </details>
    <details><summary>{t('完整结构化规格')}</summary><pre>{JSON.stringify(review.brief, null, 2)}</pre></details>
    {run.requirements?.scope && <div className="field">
      <label htmlFor="spec-topic">{t('修改范围')}</label>
      <select id="spec-topic" disabled={!!busy} value={scopeItem} onChange={event => remember(feedback, event.target.value)}>
        <option value="">{t('一般修改意见')}</option>
        {run.requirements.scope.items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </div>}
    <div className="field"><label htmlFor="spec-notes">{scopeItem
      ? t('请以“纳入”或“排除”开头，写明新的范围和理由') : t('如有遗漏或冲突，请写下修改意见')}</label>
      <textarea id="spec-notes" maxLength={6000} readOnly={!!busy} value={feedback} onChange={event => remember(event.target.value, scopeItem)} />
    </div>
    <div className="actions">
      <Button type="button" disabled={!!busy || !!scopeItem || !!feedback.trim()} onClick={() => void mutate({ ...request, decision: 'approve' })}>
        {t('确认规格并继续')}<Icon name="arrow" /></Button>
      <Button type="button" variant="outline" disabled={!!busy || !feedback.trim()}
        onClick={() => void mutate({ ...request, decision: 'revise', feedback: feedback.trim(), ...(scopeItem && { scopeItem }) })}>{t('退回修改')}</Button>
    </div>
  </section>;
}

function PrototypeReview({ run, client, busy, mutate, feedback, setFeedback, children }: {
  children: ReactNode;
  feedback: string; setFeedback: (value: string) => void;
  run: Run; client: ControlClient; busy?: string; mutate: (input: Mutation) => Promise<Run | undefined>;
}) {
  const review = run.prototypeReview!;
  const taskSheets = new Set(run.webTasks?.comparisons?.flatMap(group => group.sheets.map(sheet => sheet.path)));
  const reviewed = (run.artifacts ?? []).filter(file => !file.draft && file.stage === 'prototype' && file.kind === 'image' &&
    !(file.stageAttempt === run.webTasks?.prototypeAttempt && taskSheets.has(file.path)));
  const versions = new Map(reviewed.filter(file =>
    (file.stageAttempt === review.attempt || file.stageAttempt === undefined && review.attempt === 1))
    .map(file => [file.path, file]));
  const hasScreens = [...versions.keys()].some(path =>
    /^\.appfoundry\/prototype\/[a-z0-9-]+-(desktop|tablet|narrow|native)(-en)?\.(png|preview\.jpg)$/.test(path));
  const remaining = (review.revisionLimit ?? 1) - (review.revisionCount ?? Number(review.revisionUsed));
  const canRevise = remaining > 0 || !hasScreens;
  const submit = (decision: 'approve' | 'revise') => {
    const request = { action: 'review_prototype', runId: run.id, expectedAttempt: review.attempt } as const;
    void mutate(decision === 'approve' ? { ...request, decision } : { ...request, decision, feedback: feedback.trim() });
  };
  return <section className="panel follow-up" data-tone="warning" aria-labelledby="prototype-review-title" aria-busy={busy === 'review_prototype'}>
    <div className="follow-up-heading"><Icon name="pause" /><h2 id="prototype-review-title">{t("确认原型")}</h2></div>
    {!hasScreens && <p role="status">{t("当前版本缺少可预览的页面截图。")}</p>}
    <div className="prototype-versions">{[...new Set(reviewed
      .map(file => file.stageAttempt ?? 1))].sort((a, b) => b - a).map(attempt => {
      const files = attempt === review.attempt ? [...versions.values()] : reviewed.filter(file =>
        (file.stageAttempt ?? 1) === attempt);
      const groups = [
        { label: '页面截图', files: files.filter(file => !/\/(?:brand|visuals|app-icon|web-auditions)\//.test(file.path)) },
        { label: '任务方案截图', files: files.filter(file => file.path.includes('/web-auditions/')) },
        { label: '品牌素材', files: files.filter(file => /\/(?:brand|app-icon)\//.test(file.path)) },
        { label: '视觉配图', files: files.filter(file => file.path.includes('/visuals/')) },
      ];
      return <section key={attempt}><h3>{t('第 {0} 次尝试', attempt)}</h3>{groups.filter(group => group.files.length).map(group =>
        <div key={group.label}><h4>{t(group.label)}</h4><Artifacts gallery files={group.files} runId={run.id} client={client} /></div>)}</section>;
    })}</div>
    {children}
    {canRevise && <form className="field" id="prototype-feedback-form" onSubmit={event => {
      event.preventDefault();
      if (!busy && feedback.trim() && !feedback.includes('\0')) submit('revise');
    }}>
      <label htmlFor="prototype-feedback">{remaining > 0 ? t('视觉反馈（剩余 {0} 轮）', remaining) : t('补充截图所需的反馈')}</label>
      <textarea id="prototype-feedback" value={feedback} maxLength={6000} readOnly={!!busy}
        onChange={event => setFeedback(event.target.value)} />
    </form>}
    {feedback.includes('\0') && <p role="alert">{t('反馈包含无效字符。')}</p>}
    {!canRevise && <p>{t('本轮修改已完成，请核对新原型。')}</p>}
    <div className="actions">
      <Button type="button" disabled={!!busy || !hasScreens} onClick={() => submit('approve')}>{t("确认并继续")}</Button>
      {canRevise && <Button type="submit" form="prototype-feedback-form" variant="outline" disabled={!!busy || !feedback.trim() || feedback.includes('\0')}>
        {busy === 'review_prototype' ? t('正在提交') : t("提交反馈并精修")}
      </Button>}
    </div>
  </section>;
}

function RunInfo({ run }: { run: Run }) {
  const fields = [
    [t('工作区路径'), run.workspace],
    [t('仓库路径'), run.repoPath !== run.workspace ? run.repoPath : undefined],
    [t('基线提交'), run.baseCommit],
    [t('Git 检查点'), run.checkpoint],
    [t('交付提交'), run.deliveryCommit],
  ] as const;
  return <Disclosure className="panel run-info" title={t("运行信息")} icon="info">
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
        <span className="stage-label"><span className="stage-name">{t(stage.label)}</span>
          {executing && <small>{status === 'running' ? t('当前执行') : t('当前阶段')}</small>}
          {viewing && <small>{t("正在查看")}</small>}
        </span>
        <span className="stage-status">{t(status === 'waiting' && run.requirementsReview ? '待确认规格' :
          stage.id === 'design' && status === 'waiting' ? '待选方向' :
          stage.id === 'prototype' && status === 'waiting' ? '待确认原型' : label)}</span>
      </button>
    </li>;
  }

  return <section className="panel stage-rail" aria-label={t("阶段轨迹")} data-open={stageListOpen}>
    <div className="rail-heading"><h2>{t("阶段轨迹")}</h2>{progress}</div>
    <div className="compact-progress">
      <div><span className="progress-label meta">{t("当前阶段")}</span>
        <div className="progress-stage"><strong>{t(current.label)}</strong><Badge directionReview={current.id === 'design'} prototypeReview={current.id === 'prototype'}
          requirementsReview={!!run.requirementsReview} status={run.stages?.[current.id]?.status ?? 'pending'} /></div>
      </div>
      <Button variant="ghost" type="button" id="stage-toggle" aria-expanded={stageListOpen} aria-controls="stage-list" onClick={toggle}>
        {stageListOpen ? t('收起阶段') : t('查看阶段')}<Icon name="down" className="toggle" />
      </Button>
    </div>
    <ol className="stage-list" id="stage-list">
      {groups.map(group => group.length === 1 ? item(group[0]) :
        <li className="parallel" key={group.map(stage => stage.id).join(':')}>
          <div className="parallel-title"><Icon name="branch" />{t("并行实现")}</div><ul>{group.map(item)}</ul>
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

  return <Disclosure className="panel run-models" title={t("阶段模型")} icon="sliders">
    <form onSubmit={submit} aria-busy={busy === 'models'}>
      <p className="meta model-note">{t("配置应用于尚未开始的执行。")}</p>
      <fieldset disabled={busy === 'models'}>
        <ModelFields stages={snapshot.stages} defaults={snapshot.defaultModel} values={values}
          onChange={(id, value) => {
            setEdits(current => ({ ...current, [id]: { base: current[id] ? current[id].base : run.models?.[id], value } }));
            setInvalid(undefined);
          }} invalid={invalid} />
      </fieldset>
      {conflicts.length > 0 && <div className="actions">
        <p role="alert">{t('其他页面已更新{0}的模型设置。', snapshot.stages.filter(stage => conflicts.includes(stage.id)).map(stage => t(stage.label)).join(t('、')))}</p>
        <Button type="button" variant="outline" onClick={() => setEdits(current =>
          Object.fromEntries(Object.entries(current).filter(([id]) => !conflicts.includes(id))))}>{t("载入冲突阶段的最新设置")}</Button>
      </div>}
      <div className="actions"><Button variant="outline" type="submit" disabled={!!busy || conflicts.length > 0}>{busy === 'models' ? t('正在保存') : t('保存模型配置')}</Button></div>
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
  const stageName = t(labels.get(run.currentStage ?? '') ?? '');
  const findings = record?.review?.findings ?? [];
  const commands = record?.evidence ?? [];
  const failedCommands = commands.filter(item => !item.passed);
  const issues = findings.length
    ? findings.map(({ criterionId, message }) => ({ id: criterionId, text: message }))
    : failedCommands.map(({ id, exitCode }) => ({ id, text: <>
      <span>{id}</span>{typeof exitCode === 'number' && <span className="meta">{t(" · 退出码 ")}{exitCode}</span>}
    </> }));
  const diagnostic = run.error || record?.summary;
  const issueLabel = findings.length ? t('验收阻塞项') : t('失败命令');
  const showReverify = canContinue || record?.infrastructure === true || (isVerification && !record);

  return <section className="panel follow-up failure-panel" data-tone="danger" aria-labelledby="failure-heading" aria-busy={busy === 'retry'}>
    <div className="follow-up-heading"><Icon name="alert" />
      <h2 id="failure-heading">{stageName ? t("{0}失败", stageName) : t('运行失败')}</h2>
    </div>
    {isVerification && <ul className="failure-facts">
      {findings.length > 0 && <li><strong>{t('{0} 项阻塞', findings.length)}</strong></li>}
      {failedCommands.length > 0 && <li><strong>{t('{0} 条命令失败', failedCommands.length)}</strong></li>}
      {commands.length > 0 && <li>{commands.length - failedCommands.length}/{commands.length}{t(" 条命令通过")}</li>}
      {record?.infrastructure && <li>{t("执行环境异常")}</li>}
      {hasBudget && <li>{exhausted ? t('修复额度已用完') : t('已用修复轮数')} · {repairCount}/{maxRepairs}</li>}
    </ul>}
    {issues.length > 0 ? <ul className="failure-issues" aria-label={issueLabel}>
      {issues.slice(0, 2).map(({ id, text }, index) =>
        <li key={`${id}:${index}`}><p className="failure-excerpt">{text}</p></li>)}
    </ul> : diagnostic && <p className="failure-diagnostic evidence-prose failure-excerpt">{diagnostic}</p>}
    <div className="actions">
      {canContinue && <Button type="button" disabled={!!busy} onClick={() => void mutate({
        action: 'retry', runId: run.id, continueRepair: true, expectedVerifyAttempt,
      })}>
        <Icon name="retry" />{t("增加 1 轮并继续修复")}</Button>}
      <Button type="button" variant={canContinue ? 'outline' : 'default'} disabled={!!busy}
        onClick={() => void mutate({ action: 'retry', runId: run.id, ...(expectedVerifyAttempt && { expectedVerifyAttempt }) })}>
        {!canContinue && <Icon name="retry" />}
        {busy === 'retry' && !canContinue ? t('正在重试') : showReverify ? t('重新验收') : t('重试')}
      </Button>
      {report && <Button type="button" variant="ghost" onClick={() => onReport(report.id)}>
        {isVerification && !record ? t('查看上次验收报告') : t('查看最新验收报告')}<Icon name="chevron" />
      </Button>}
    </div>
    {(!report || !record) && (issues.length > 0 || diagnostic) && <Disclosure className="failure-details" title={t("查看完整诊断")} icon="file">
      {issues.length > 0 ? <ul className="failure-issues" aria-label={t("完整{0}", issueLabel)}>
        {issues.map(({ id, text }, index) => <li key={`${id}:${index}`}>{text}</li>)}
      </ul> : <p className="failure-diagnostic evidence-prose">{diagnostic}</p>}
    </Disclosure>}
  </section>;
}

export function RunDetail({ run, snapshot, hasError, feedback, client, draft, remember, prototypeDrafts, rememberPrototype, mutate, busy }: {
  run?: Run; snapshot?: Snapshot; hasError: boolean; feedback: ReactNode; client: ControlClient;
  prototypeDrafts: Map<string, string>; rememberPrototype: (key: string, value: string) => void;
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
  const graph = run?.stageGraph ?? snapshot?.stageGraph;
  const verifyId = graph?.onVerificationFailure?.next ?? 'verify';
  const repairId = graph?.onVerificationFailure?.stage ?? 'debug';
  const tasks = run?.webTasks && <WebTasks run={run} client={client} verifyId={verifyId} repairId={repairId} />;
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
  const progressText = run?.requirementsReview ? '待确认规格' :
    waiting && run?.currentStage === 'design' ? '待选方向' :
    run?.status === 'waiting' && run.currentStage === 'prototype' ? '待确认原型' : run && statusLabels[run.status]?.[0];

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

  const reviewingPrototype = waiting && run?.currentStage === 'prototype' && run.prototypeReview;
  const reviewingDirection = waiting && run?.currentStage === 'design' && run.directionReview;
  const reviewingSpec = waiting && run?.requirementsReview;
  const currentRound = reviewingSpec ? reviewingSpec.digest : waiting && !reviewingPrototype && !reviewingDirection
    ? JSON.stringify([run?.conversation?.length ?? 0, run?.questions ?? []]) : '';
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

  const cancelResult = run?.status === 'completed' ? 'delivered' : run?.status === 'cancelled' ? 'cancelled' : undefined;
  return <div className="detail" ref={detail} data-af-page="run-detail">
    <BackLink />
    <div className="run-heading">
      <div className="run-heading-main">
        <div className="title-line" data-af-feature={cancelResult && 'cancel-run'} data-af-state={cancelResult}>
          <h1 tabIndex={-1}>{run?.title ?? t('运行详情')}</h1>{run && <Badge status={run.status} directionReview={!!reviewingDirection}
            prototypeReview={run.currentStage === 'prototype'} requirementsReview={!!reviewingSpec} />}
        </div>
        {run && <p className="run-meta meta"><span>{modeLabel(run.mode)}</span><span>{platformLabel(run.platforms)}</span>
          {marketLabel(run.modulePlan?.market ?? run.market) && <span>{marketLabel(run.modulePlan?.market ?? run.market)}</span>}
          <span>{t("创建于 ")}<Time value={run.createdAt} /></span></p>}
      </div>
      {run && <div className="actions">
        <Copy label={t("运行链接")} value={new URL(runHref(run.id), location.origin).href} icon="link" />
        {cancelable && <Button ref={dialogTrigger} type="button" variant="outline" disabled={!!busy}
          onClick={() => { dialogForFailed.current = endFailed; dialog.current?.showModal(); }}>{busy === 'cancel' ? t('正在取消') : endFailed ? t('结束此运行') : t('取消运行')}</Button>}
      </div>}
    </div>
    {feedback}
    {!run && !hasError && <Loading>{t("正在读取运行")}</Loading>}
    {run && <>
      <div role="status" className="sr-only">{progressText && t(progressText)} {t(roundNotice)}</div>
      {reviewingDirection ? <DirectionReview key={run.id + '/' + reviewingDirection.attempt} run={run} client={client} busy={busy} mutate={mutate} />
        : reviewingPrototype
        ? <PrototypeReview feedback={prototypeDrafts.get(run.id + '/' + reviewingPrototype.attempt) ?? ''} setFeedback={value => rememberPrototype(run.id + '/' + reviewingPrototype.attempt, value)} key={reviewingPrototype.attempt} run={run} client={client} busy={busy} mutate={mutate}>{tasks}</PrototypeReview>
        : reviewingSpec ? <SpecificationReview key={currentRound} run={run} mutate={mutate} busy={busy}
          feedback={draft?.round === currentRound ? draft.answers.feedback ?? '' : ''}
          scopeItem={draft?.round === currentRound ? draft.answers.scopeItem ?? '' : ''}
          remember={(feedback, scopeItem) => remember({ round: currentRound, answers: { feedback, scopeItem } })} />
          : waiting && <Answers run={run} draft={draft} remember={remember} mutate={mutate} busy={busy} />}
      {run.status === 'failed' && <RunFailure run={run} labels={labels} verifyId={verifyId}
        onReport={showReport} mutate={mutate} busy={busy} />}
      {run.requirements && !reviewingSpec && <Requirements run={run} report={run.requirements} />}
      {!reviewingPrototype && tasks}
      <RunInfo run={run} />
      {stage && current ? <div className="run-grid">
        <StageRail groups={groups} run={run} current={current} selected={stage.id} stageListOpen={stageListOpen} select={selectStage}
          toggle={() => { setRequestedReport(undefined); setFocusTarget(undefined); setStageListOpen(!stageListOpen); }}
          progress={<span className="meta">{completedGroups}/{applicableGroups.length}{t(" 已完成")}</span>} />
        {(!compact || !stageListOpen) && <Evidence run={reviewingPrototype && stage.id === 'prototype' ? {
          ...run, artifacts: run.artifacts?.filter(file => file.draft || file.stage !== 'prototype' || file.kind !== 'image'),
        } : run} stage={stage} labels={labels} defaults={snapshot?.defaultModel} client={client} tab={tab}
          changeTab={value => { setRequestedReport(undefined); setTab(value); }} pinStage={() => setSelected(stage.id)}
          verifyId={verifyId} repairId={repairId} showStages={showStages} requestedReport={requestedReport} />}
      </div> : <Notice title={t("暂无阶段证据")} tone="neutral" />}
      {editableModels && snapshot && <StageModels run={run} snapshot={snapshot} mutate={mutate} busy={busy} />}
      <dialog className="cancel-dialog" ref={dialog} aria-labelledby="cancel-title" aria-describedby="cancel-description"
        data-af-feature="cancel-run" data-af-state="confirm-cancel"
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
        onClose={event => {
          // Native focus restoration can precede the queued close event and the user's next Tab.
          const focused = document.activeElement;
          if (focused && focused !== document.body && !event.currentTarget.contains(focused)) return;
          if (dialogTrigger.current) dialogTrigger.current.focus();
          else detail.current?.querySelector('h1')?.focus();
        }}>
        <h2 id="cancel-title">{endFailed ? t('结束此运行？') : t('取消这次运行？')}</h2>
        <p id="cancel-description">{endFailed ? t('运行将移入历史，已有产物和失败记录仍可查看。') : t('执行会停止，已发布的产物仍可查看。')}</p>
        <div className="actions">
          <Button type="button" variant="outline" onClick={() => dialog.current?.close()} data-safe-action>{endFailed ? t('保留待处理') : t('继续运行')}</Button>
          <Button type="button" variant="destructive" onClick={() => {
            dialog.current?.close();
            void mutate({ action: 'cancel', runId: run.id, ...(endFailed && { expectedStatus: 'failed' }) });
          }}>{endFailed ? t('结束此运行') : t('取消运行')}</Button>
        </div>
      </dialog>
    </>}
  </div>;
}
