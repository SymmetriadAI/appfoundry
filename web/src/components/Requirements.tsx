import type { Run, WebObservation } from '../lib/control';
import { currentLocale, t, type Locale } from '../lib/locale';
import { marketLabel, platformLabel, verificationState } from '../lib/presentation';
import { Disclosure } from './Common';
import { amountText, DecisionTables } from './DecisionTables';
import { Icon } from './Icon';

const sources = {
  confirmed: '用户已确认', fact: '已有事实', default: '采用默认值',
  excluded: '明确排除', na: '不适用', open: '仍需确认',
};
const actions = { allow: '允许', deny: '拒绝', keep: '保留', remove: '移除', write: '写入', notify: '通知' };
const choices = { open: '仍需确认', answered: '已回答，待建模', included: '纳入范围', excluded: '明确排除' };
type Labels = Record<string, Record<Locale, string>>;
const { modules, decisions }: { modules: Labels; decisions: Labels } = import.meta.env.APPFOUNDRY_MODULE_LABELS;
const moduleName = (id: string) => modules[id]?.[currentLocale()] ?? id;
const labels: Record<string, string> = {
  empty: '空结果', failure: '失败处理', validation: '输入校验', duplicates: '重复操作',
  permission: '操作权限', confirmation: '执行确认', retention: '数据保留', recovery: '恢复策略',
  conflict: '并发冲突', filters: '筛选条件', reset: '重置条件', progress: '进度反馈',
  'web-initial': '初始操作', 'web-edit-mode': '初始编辑状态', 'web-amount': '金额变化',
  'web-fee-scope': '费用与选项范围',
  'web-record-recall': '记录识别与恢复', 'web-record-reload': '刷新后保留的内容',
  'web-record-clear': '清除范围与空状态', 'web-record-collision': '同名记录的处理',
  'web-trigger': '操作入口', 'web-result': '操作结果', 'web-scope': '操作所在区域',
  retry: '重试条件', cancellation: '取消条件', limits: '文件限制', visibility: '可见范围', denial: '拒绝访问',
};

type RequirementProps = { run: Run; report: NonNullable<Run['requirements']> };

function describeStep(action: string | undefined, name: string) {
  switch (action) {
    case 'observe': return t('确认“{0}”可见', name);
    case 'click': return t('点击“{0}”', name);
    case 'check': return t('选中“{0}”', name);
    case 'uncheck': return t('取消选中“{0}”', name);
    case 'fill': return t('填写“{0}”', name);
    case 'value': return t('核对“{0}”的值', name);
    case 'selectDate': return t('在“{0}”中选择日期', name);
    default: return name;
  }
}

type Rule = RequirementProps['report']['rows'][number]['rule'];
const failureReasons: Record<string, string> = {
  ambiguous: '匹配到多个控件或区域', 'not-found': '未找到控件或区域', hidden: '控件或区域不可见',
  'record-set': '列表包含多余记录', 'record-order': '记录顺序不符',
  'record-difference': '两条记录的实际差异与预期不符',
  'empty-message': '记录已清空，缺少预期的空状态提示', 'reload-failed': '未能在原地址完成刷新',
  disabled: '控件不可用', 'wrong-route': '页面路径不符', 'transfer-mismatch': '跨页数据不一致',
  'unexpected-visible': '应隐藏的内容仍可见', unreadable: '未读到唯一有效的值', mismatch: '实际结果与预期不符',
};
const mutationStatus = { killed: '已检出缺陷', survived: '未检出缺陷', invalid: '变异执行无效', unreached: '未执行到变异点' };

function describeObservation(item: WebObservation, name: string, observations: WebObservation[], rule: Rule) {
  const subject = item.read === 'itemCount' ? t('{0}的记录数', name) : item.label ? name + ' · ' + item.label : name;
  if (item.action === 'capture') return t('记录第 {0} 步“{1}”的值', item.step, subject);
  const { fact = '', history, edge, sameAs, plus, column } = item.expect;
  const prior = observations.find(o => o.action === 'capture' && o.as === (sameAs ?? plus));
  let detail = t('核对“{0}”的值', subject);
  if (sameAs && prior) detail = t('“{0}”与第 {1} 步一致', subject, prior.step);
  if (fact || column) {
    const expected = column ? item.expected : history ? rule?.journeys?.find(j => j.id === history)?.facts[fact]
      : edge ? rule?.exceptions.find(e => e.edge === edge)?.facts?.[fact]
      : rule?.webFacts?.[fact]?.value ?? rule?.facts?.[fact];
    if (expected === null) detail = t('“{0}”不应显示', subject);
    else if (item.read === 'amount' && item.currency && typeof expected === 'number') {
      const amount = amountText(item.currency, Math.abs(expected));
      if (plus && prior) detail = expected === 0 ? t('“{0}”与第 {1} 步一致', subject, prior.step)
        : t(expected > 0 ? '“{0}”比第 {1} 步增加 {2}' : '“{0}”比第 {1} 步减少 {2}', subject, prior.step, amount);
      else detail = t('“{0}”应为 {1}', subject, (expected < 0 ? '−' : '') + amount);
    } else if (typeof expected === 'boolean') {
      detail = item.read === 'editable'
        ? t(expected ? '“{0}”可编辑' : '“{0}”为只读', subject)
        : t(expected ? '“{0}”已选中' : '“{0}”未选中', subject);
    } else detail = t('“{0}”应为 {1}', subject, expected ?? fact);
  }
  return detail + ' · ' + item.source;
}

type WebPath = NonNullable<RequirementProps['report']['webCoverage']>['journeys'][number];

function recordStep(path: WebPath, step: number, nameOf: (id: string) => string) {
  const name = nameOf(path.controls[step - 1]);
  const reload = path.reloads?.find(r => r.step === step);
  if (reload) return t('刷新页面并复查前 {0} 步', reload.repeat) + ' · ' + reload.source;
  const action = path.recordActions?.find(r => r.step === step);
  if (action) {
    const label = t(action.action === 'openRecord' ? '打开“{0}”中的记录 {1}' : '从“{0}”删除记录 {1}', name, action.record);
    return [label, ...(action.fresh ? [t('确认“{0}”首次出现', nameOf(action.fresh))] : []), action.source].join(' · ');
  }
  const list = path.collections?.find(r => r.step === step);
  if (!list) return;
  if (list.empty) return t('“{0}”应为空并显示“{1}”', name, list.empty) + ' · ' + list.source;
  const identities = list.items.map(item => {
    const fields = item.fields.map(key => {
      const capture = path.observations?.find(o => o.action === 'capture' && o.as === key);
      const field = capture ? nameOf(path.controls[capture.step - 1]) + ' #' + capture.step : key;
      return item.dateDescription === key ? t('日期说明 {0}', field) : field;
    });
    return item.id + ' (' + fields.join(' + ') + ')';
  });
  const mode = list.match === 'contains' ? '“{0}”应包含 {1}' :
    list.match === 'ordered' ? '“{0}”应依次且仅列出 {1}' : '“{0}”应仅包含 {1}';
  const check = t(mode, name, identities.join(' / '));
  const difference = list.differBy?.[0];
  const capture = difference && path.observations?.find(o => o.action === 'capture' && o.as === difference);
  return [check, ...(capture ? [t('仅“{0}”应不同', nameOf(path.controls[capture.step - 1]))] : []),
    list.source].join(' · ');
}

function WebHandoffs({ run, report }: RequirementProps) {
  if (!report.webHandoffs?.length) return null;
  const events = run.verification?.coverage?.find(item => item.layer === 'web-e2e')?.handoffs;
  const retry = run.stageGraph?.onVerificationFailure;
  const { oldRecord } = verificationState(run, retry?.next ?? 'verify', retry?.stage ?? 'debug');
  const reasons = { identity: '记录不一致', session: '独立会话未就绪', journey: '操作路径未通过', cleanup: '会话清理失败' };
  return <>
    <h4>{t('跨角色交接')}{oldRecord && ' · ' + t('上次验收')}</h4>
    <ul>{report.webHandoffs.map(item => <li key={item.id}>
      <span className="meta"><code>{item.id}</code> · {item.entity} · {item.source}</span>
      <div>
        <p>{item.legs.map(leg => leg.actor + ' / ' + leg.journey).join(' → ')}</p>
        {[1440, 390].map(width => {
          const result = events?.find(row => row.width === width && row.id === item.id);
          const actor = result?.leg && item.legs[result.leg - 1]?.actor;
          return <p key={width} className="meta" data-pending={result?.status === 'failed'}>{width} px · {t(
            result?.status === 'failed' ? '未通过' : result?.status === 'passed' ? '实测通过' : '尚未执行')}
            {actor && ' · ' + actor}{result?.reason && ' · ' + t(reasons[result.reason])}</p>;
        })}
      </div>
    </li>)}</ul>
  </>;
}

function WebJourneys({ run, report }: RequirementProps) {
  const web = report.webCoverage;
  if (!web) return null;
  const titles = new Map(report.rows.map(row => [row.id, row.title]));
  const entries = new Map(report.entryCases?.map(entry => [entry.id, entry]));
  const steps = new Map(report.rows.flatMap(row => row.page?.journeys?.map(path => [path.id, path.steps] as const) ?? []));
  const layer = run.verification?.coverage?.find(item => item.layer === 'web-e2e');
  const results = new Map(layer?.journeys?.map(item => [item.id, item]));
  const active = web.journeys.filter(path => !path.inactive);
  const passed = active.filter(path => results.get(path.id)?.status === 'passed').length;
  const assertions = active.flatMap(path => path.observations ?? []).filter(o => o.action === 'assert').length;
  const transitions = active.flatMap(path => path.transitions ?? []).length;
  const collections = active.flatMap(path => path.collections ?? []).length;
  const operations = active.flatMap(path => path.recordActions ?? []).length;
  const reloads = active.flatMap(path => path.reloads ?? []).length;
  const rules = new Map(report.rows.map(row => [row.id, row.rule]));
  const trials = run.verification?.evidence?.flatMap(e => e.mutation?.journeyId ? [e.mutation] : []) ?? [];
  const gaps = web.missingFeatures.length + web.unvisited.length;
  const outcomes = report.webOutcomes;
  const verified = outcomes?.compared.filter(({ checks }) =>
    checks.length > 0 && checks.every(check => results.get(check.journey)?.status === 'passed')).length;
  return <article>
    <h3>{t('网页操作路径')}</h3>
    <WebHandoffs run={run} report={report} />
    <p>{t('已标注控件的功能 {0}/{1} · 已纳入路径的控件 {2}/{3}',
      web.withControls, web.features, web.inJourneys, web.controls)}</p>
    {outcomes && outcomes.features > 0 && <details className="disclosure">
      <summary>{t('本次有操作后结果比对的功能 {0}/{1}', outcomes.compared.length, outcomes.features)}
        <Icon name="down" className="toggle" /></summary>
      <p>{t('仅统计路径中核对的值、跨页数据和可见变化。功能的其他行为仍需单独验收。')}</p>
      {layer && outcomes.compared.length > 0 && <p>
        {t('相关比对路径全部通过的功能 {0}/{1}', verified ?? 0, outcomes.compared.length)}
      </p>}
      <ul>
        {([['未标注控件', outcomes.unmapped], ['未纳入路径', outcomes.unvisited],
          ['路径缺少结果比对', outcomes.noComparison]] as const).map(([label, ids]) =>
          ids.map(id => <li key={id}><span className="meta">{t(label)}</span><span>{titles.get(id) ?? id}</span></li>))}
        {outcomes.compared.map(({ feature, checks }) => <li key={feature}>
          <span className="meta">{titles.get(feature) ?? feature}</span>
          <span>{[...new Set(checks.map(c => c.journey + ' · ' + t('第 {0} 步', c.step)))].join(' / ')}</span>
        </li>)}
      </ul>
    </details>}
    {gaps > 0 && <details className="disclosure">
      <summary data-pending>{t('查看 {0} 项映射缺口', gaps)}<Icon name="down" className="toggle" /></summary>
      <ul>
        {web.missingFeatures.map(id => <li key={'feature-' + id}>
          <span className="meta">{t('未标注控件')}</span><span>{titles.get(id) ?? id}</span>
        </li>)}
        {web.unvisited.map(id => <li key={'control-' + id}>
          <span className="meta">{t('未纳入路径')}</span><span>{entries.get(id)?.name ?? id} · <code>{id}</code></span>
        </li>)}
      </ul>
    </details>}
    {web.journeys.length > 0 && <>
      {active.length > 0 && <p>{t('浏览器实测通过 {0}/{1} 条路径', passed, active.length)}</p>}
      {((run.protocolVersion ?? 0) >= 28 || assertions + transitions > 0) && <p>
        {t('本次计划核对 {0} 项有来源的结果和 {1} 次状态变化', assertions, transitions)}
      </p>}
      {collections + reloads > 0 && <p>
        {t('计划核对 {0} 次列表内容、{1} 次记录操作和 {2} 次刷新结果', collections, operations, reloads)}
      </p>}
      <ul>{web.journeys.map(path => {
        const numbered = path.table || path.collections || path.reloads;
        const result = path.inactive ? undefined : results.get(path.id);
        const reason = result?.reason && Object.hasOwn(failureReasons, result.reason) ? failureReasons[result.reason] : undefined;
        const nameOf = (id: string) => {
          const entry = entries.get(id);
          return entry?.names?.[path.locale] ?? entry?.name ?? id;
        };
        const status = path.inactive ? t('不在本次变更范围') : result?.status === 'failed' ? result.step
          ? t('第 {0}/{1} 步失败', result.step, path.controls.length) : t('未通过')
          : result?.status === 'passed' ? t('实测通过') : t('尚未执行');
        const details = path.controls.map((id, index) => {
          const observation = path.observations?.find(o => o.step === index + 1);
          const edge = path.transitions?.find(edge => edge.step === index + 1);
          const repeat = path.reloads?.find(r => index + 1 > r.step && index + 1 <= r.step + r.repeat);
          const label = recordStep(path, index + 1, nameOf) ?? (observation && !path.inactive
            ? describeObservation(observation, nameOf(id), path.observations ?? [], rules.get(entries.get(id)?.feature ?? ''))
            : describeStep(path.actions?.[index] ?? steps.get(path.id)?.[index]?.action, nameOf(id)));
          const absent = path.absences?.find(check => check.step === index + 1)?.controls ?? [];
          const detail = [...(repeat ? [t('刷新后复查第 {0} 步', index - repeat.repeat)] : []), label,
            ...absent.map(control => t('确认“{0}”不可见', nameOf(control))),
            ...(edge && !path.inactive ? [edge.from + ' → ' + edge.to, edge.source] : []),
            ...(result?.step === index + 1 && reason ? [t(reason)] : [])].join(' · ');
          return <span key={index}>{numbered ? index + 1 + '. ' : index > 0 && ' → '}
            {result?.step === index + 1 ? <strong data-pending>{detail}</strong> : detail}</span>;
        });
        return <li key={path.id}>
          <span className="meta" data-pending={result?.status === 'failed'}>{status}</span>
          <div><code>{path.id}</code> · {path.locale}<br/>
            {numbered ? <details className="disclosure decision-path" open={result?.status === 'failed'}>
              <summary>{t('查看 {0} 步核验', path.controls.length)}<Icon name="down" className="toggle" /></summary>
              {details}
            </details> : details}
            {trials.filter(trial => trial.journeyId === path.id).map((trial, i) =>
              <span key={i} data-pending={trial.status !== 'killed'}><br/>
                {t('第 {0} 步故障注入', trial.step ?? '')} · {t(mutationStatus[trial.status])} · <code>{trial.fact}</code>
              </span>)}
          </div>
        </li>;
      })}</ul>
    </>}
  </article>;
}

export function Requirements({ run, report }: RequirementProps) {
  const { rows, pending } = report;
  const titles = new Map(rows.map(row => [row.id, row.title]));
  const evidence = run.verification?.evidence ?? [];
  const coverage = run.verification?.coverage;
  const layers = { 'web-e2e': '浏览器端到端', 'native-e2e': '原生端到端', backend: '服务层' };
  const rules = new Map<string, string[]>();
  for (const layer of coverage ?? []) for (const rule of layer.rules ?? []) {
    const parts = rules.get(rule.id) ?? [];
    parts.push(t(layers[layer.layer]) + ' ' + t('通过 {0}/{1}', rule.passed, rule.expected));
    rules.set(rule.id, parts);
  }
  const verifiedCases = new Set(coverage?.flatMap(layer => layer.cases.filter(item =>
    layer.complete && item.expected === item.passed).map(item => item.id)));
  const observed = new Set(evidence.flatMap(check => check.features?.map(f => f.id + '/' + f.state) ?? []));
  const passed = new Set(evidence.flatMap(check => check.passed ? check.caseIds ?? [] : []));
  const verifiedEntries = new Set(evidence.flatMap(check => check.passed ? check.features?.flatMap(f => f.entryIds ?? []) ?? [] : []));
  const review = run.verification?.review;
  const reviewing = !!run.requirementsReview;
  return <Disclosure className="panel requirements" icon="branch" title={t('功能与验收')}
    extra={<span className="meta" data-pending={!!pending}>
      {pending ? t('{0} 项待确认', pending) : t('{0} 项功能', rows.length)}
    </span>}>
    {run.specification && <p className="meta">{t('已确认第 {0} 版', run.specification.revision)} · <code>{run.specification.digest.slice(0, 12)}</code></p>}
    {report.ruleCoverage && <article>
      <h3>{t('业务规则覆盖')}</h3>
      <p data-pending={report.ruleCoverage.missing > 0}>
        {t('已关联断言 {0} 项 · 缺少断言 {1} 项 · 排除或不适用 {2} 项',
          report.ruleCoverage.linked, report.ruleCoverage.missing, report.ruleCoverage.excluded)}
      </p>
      <p className="meta">{t('仅统计本次识别的规则，执行结果按场景单独核对。')}</p>
    </article>}
    {!!report.industry?.length && <article>
      <h3>{t('行业规则')}</h3>
      <ul>{report.industry.map(item => {
        const execution = rules.get(item.feature + '/industry:' + item.id);
        const attempt = evidence.find(e => e.mutation?.rule === item.id);
        const trial = attempt?.mutation;
        const skipped = run.verification?.skipped?.find(e => e.kind === 'application-mutation' && e.rule === item.id);
        return <li key={item.id}>
          <span className="meta" data-pending={item.status === 'missing'}>{marketLabel(item.market)} · {t(item.sector)}</span>
          <span>{t(item.challenge)}
            {item.feature && <> → {titles.get(item.feature) ?? item.feature} · <code>{item.refs?.join(', ')}</code></>}
            {item.status === 'missing' && <> · {t('缺少断言')}</>}
            {item.reason && <> · {t('明确排除')} · {item.reason}</>}
            {execution && <> · {execution.join(' · ')}</>}
            {trial && <span data-pending={!attempt.passed}> · {t('应用变异')} · {t(mutationStatus[trial.status])} · <code>{trial.fact}</code></span>}
            {skipped && <span data-pending> · {t('应用变异未执行')} · {skipped.reason}</span>}
          </span>
        </li>;
      })}</ul>
    </article>}
    {!!coverage?.length && <article>
      <h3>{t('场景覆盖')}</h3>
      <ul>{coverage.map(layer => <li key={layer.layer}>
        <span>{t(layers[layer.layer])}</span>
        <span className="meta" data-pending={!layer.complete}>{t('通过 {0}/{1}', layer.passed, layer.expected)}
          {!layer.complete && <> · {t('验证未完成')}</>}</span>
      </li>)}</ul>
    </article>}
    {!!report.omissions?.length && <article>
      <h3>{t('上轮规格复核意见')}</h3>
      <ul>{report.omissions.map((item, index) => <li key={index}><span>{item}</span></li>)}</ul>
    </article>}
    {report.scope && <article>
      <h3>{t('领域范围清单')}</h3>
      <ul>{report.scope.items.map(item => <li key={item.id}>
        <span className="meta" data-pending={item.status === 'open'}>{t(choices[item.status])}</span>
        <span>{item.label}{item.feature && <> → {titles.get(item.feature) ?? item.feature}</>}
          {item.reason && <> · {item.reason}</>}{item.evidence && <> · {t('依据')} “{item.evidence}”</>}</span>
      </li>)}</ul>
    </article>}
    <DecisionTables run={run} report={report} />
    <WebJourneys run={run} report={report} />
    {!!report.entryCases?.length && <article>
      <h3>{t('页面入口验收')}</h3>
      <ul>{report.entryCases.map(entry => <li key={entry.id}>
        <span className="meta" data-pending={!verifiedEntries.has(entry.id)}>
          {t(verifiedEntries.has(entry.id) ? '入口已验证' : '待验证')}</span>
        <span>{titles.get(entry.feature) ?? entry.feature} · <code>{entry.route}</code> · {entry.state}
          {entry.within && <> · {[entry.within].flat().map(r => [r.role, r.name].filter(Boolean).join(' ')).join(' → ')}</>}
          {' → '}{entry.role} “{entry.name}”
          {entry.transfer && entry.destination && <> → <code>{entry.destination.route}</code> · {entry.transfer.state}
            {' · '}{entry.transfer.carry.map(field => field.key).join(', ')}</>}</span>
      </li>)}</ul>
    </article>}
    {!!report.reviewCases?.length && <article>
      <h3>{t('独立复核用例')}</h3>
      <ul>{report.reviewCases.map(item => <li key={item.id}>
        <span className="meta">
          {t(review?.findings?.some(f => f.criterionId === item.id) ? '复核发现问题'
            : review?.reviewedCaseIds?.includes(item.id) ? '已复核' : '待复核')}</span>
        <span>{titles.get(item.feature) ?? item.feature} · {item.challenge}</span>
      </li>)}</ul>
    </article>}
    {!!run.modulePlan?.waves.length && <article>
      <h3>{t('模块复用计划')}</h3>
      <p>{run.modulePlan.waves.map(wave => wave.map(moduleName).join(t('、'))).join(' → ')}</p>
      {run.modulePlan.modules.some(mod => mod.profiles?.includes('follow-approval')) &&
        <p className="meta">{t('已启用关注审批模型，核对申请代次、双向关系、权限和通知。')}</p>}
      <ul>{run.modulePlan.modules.flatMap(mod => mod.cases.map(item =>
        <li key={item.id} title={item.id}>
          <span>{moduleName(mod.id)} {marketLabel(item.market)}</span>
          <span>{item.featureIds.map(id => titles.get(id) ?? id).join(t('、'))}
            <span className="meta"> · {platformLabel([item.platform])} · {passed.has(item.id) && (!coverage || verifiedCases.has(item.id)) ? t('用例已执行') : t('待验证')}</span>
          </span>
        </li>))}</ul>
    </article>}
    {!rows.length && !report.scope && <p className="meta">{t('本次没有涉及已建模的功能。')}</p>}
    {rows.map(row => {
      const featureResults = coverage?.flatMap(layer => layer.features.filter(item => item.id === row.id)
        .map(item => ({ ...item, layer: layer.layer })));
      const states = row.platform === 'web' && row.page?.states;
      const missing = states && states.filter(state => !observed.has(row.id + '/' + state));
      const result = !run.verification ? t('尚未执行') : states && missing
        ? t('页面状态 {0}/{1}', states.length - missing.length, states.length)
        : row.caseIds?.length && row.caseIds.every(id => passed.has(id) && (!coverage || verifiedCases.has(id)))
          ? t('用例已执行') : t('缺少通过记录');
      return <article key={row.id}>
        <div className="requirement-title"><h3>{row.title}</h3>
          <span className="meta" data-pending={row.required !== row.resolved}>
            {t('已明确 {0}/{1} 项决策', row.resolved, row.required)}
          </span>
        </div>
        <p>{row.expected}</p>
        <p className="meta">{row.actor} · {row.flowId} → {row.id}
          {row.page && <> → {row.page.id} <code>{row.page.route}</code></>}
          {row.operationId && <> → <code>{row.operationId}</code></>}
        </p>
        <ul>{Object.entries(row.decisions).map(([key, decision]) => <li key={key}>
          <span className="meta" data-pending={decision.source === 'open'}>
            {decisions[key]?.[currentLocale()] ?? (Object.hasOwn(labels, key) ? t(labels[key])
              : /^(table|web-combination)-[a-f0-9]{16}$/.test(key) ? t('组合规则') : key)} · {t(run.requirementsPolicy === 2 && !run.specification && decision.source === 'confirmed'
              ? '来自用户输入' : sources[decision.source])}
          </span>
          <span>{decision.value}{decision.evidence && <span className="meta"> · {t('依据')} “{decision.evidence}”</span>}</span>
        </li>)}</ul>
        {row.rule && <ul>
          <li><span className="meta">{t('角色权限')}</span><span>
            {Object.entries(row.rule.access).map(([who, access]) => who + ' · ' + t(actions[access])).join(' / ')}</span></li>
          <li><span className="meta">{t('执行结果')}</span><span>
            {Object.entries(row.rule.effects).map(([what, effect]) => t(actions[effect]) + ' ' + what).join(' / ') || t('无数据变更')}</span></li>
          {row.rule.exceptions.map(({ edge, expected }) => <li key={edge}>
            <span className="meta">{t('例外 {0}', edge)}</span><span>{expected}</span></li>)}
          {Object.entries(row.rule.counterparts ?? {}).map(([platform, other]) => <li key={platform}>
            <span className="meta">{platform}</span><span>{other.feature || t('排除') + ' · ' + other.excluded}</span></li>)}
        </ul>}
        {row.transitions > 0 && <p>{t('已检查 {0} 条状态规则', row.transitions)}</p>}
        {row.ruleCoverage && <details className="disclosure">
          <summary>{t('查看规则与断言')}<Icon name="down" className="toggle" /></summary>
          <ul>
            {row.ruleCoverage.missing.map(key => <li key={key}>
              <code>{key}</code><span data-pending>{t('缺少断言')}</span>
            </li>)}
            {Object.entries(row.ruleCoverage.linked).map(([key, refs]) => <li key={key}>
              <code>{key}</code><span>{refs.join(' · ')}<br/>
                <span className="meta">{rules.get(row.id + '/' + key)?.join(' · ') ?? t('尚未执行')}</span>
              </span>
            </li>)}
            {Object.entries(row.ruleCoverage.excluded).map(([key, reason]) => <li key={key}>
              <code>{key}</code><span>{t('排除或不适用')} · {reason}</span>
            </li>)}
          </ul>
        </details>}
        {row.scenarioCount && <p>{t('已推导 {0} 个场景', row.scenarioCount)}</p>}
        {featureResults?.map(feature => <p key={feature.layer} data-pending={feature.passed !== feature.expected}>
          {t(layers[feature.layer])} · {t('功能场景通过 {0}/{1}', feature.passed, feature.expected)}</p>)}
        {!reviewing && <>
          <p>{row.caseIds?.length ? <>{t('验收用例')} · <code>{row.caseIds.join(', ')}</code></> : t('待关联验收用例')}</p>
          <p>{t('最近一次验收')} · {result}</p>
        </>}
        {run.verification && missing && missing.length > 0 &&
          <p data-pending>{t('未观测到')} · <code>{missing.join(', ')}</code></p>}
      </article>;
    })}
  </Disclosure>;
}
