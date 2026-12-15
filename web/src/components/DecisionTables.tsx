import type { DecisionTable, Run } from '../lib/control';
import { t } from '../lib/locale';
import { Icon } from './Icon';

const issues = {
  gap: '没有适用规则', incomplete: '缺少结果', overlap: '规则重叠', conflict: '结果冲突',
};

export function amountText(currency: string, amount: number) {
  const digits = String(Math.abs(amount)).padStart(3, '0');
  return (amount < 0 ? '−' : '') + currency + ' ' + digits.slice(0, -2) + '.' + digits.slice(-2);
}

function selection(table: DecisionTable, when: Record<string, boolean>) {
  return table.inputs.map(key =>
    t(when[key] ? '“{0}”已选中' : '“{0}”未选中', table.columns[key].label ?? key)).join(' · ');
}

function expected(value: boolean | string | number | null, currency?: string) {
  if (value === null) return t('不显示此行');
  if (typeof value === 'boolean') return t(value ? '是' : '否');
  if (typeof value === 'number' && currency) return amountText(currency, value);
  return value;
}

export function DecisionTables({ run, report }: { run: Run; report: NonNullable<Run['requirements']> }) {
  if (!report.decisionTables?.length) return null;
  const results = new Map(run.verification?.coverage?.find(layer => layer.layer === 'web-e2e')?.journeys?.map(j => [j.id, j.status]));
  const titles = new Map(report.rows.map(row => [row.id, row.title]));
  return <article>
    <h3>{t('业务决策表')}</h3>
    <p className="meta">{t('仅检查已声明的选项和结果。浏览器验收单独计数。')}</p>
    {report.decisionTables.map(table => {
      const { web, columns } = table;
      const ids = web?.journeys ?? [];
      const passed = ids.filter(id => results.get(id) === 'passed').length;
      const failed = ids.filter(id => results.get(id) === 'failed').length;
      const label = (key: string) => columns[key].label ?? key;
      return <section key={table.feature} className="decision-table">
        <h4>{titles.get(table.feature) ?? table.feature}</h4>
        <p data-pending={table.issues.length > 0}>{t('{0}/{1} 种组合有唯一且完整的结果', table.unique, table.combinations)}</p>
        {web ? <p data-pending={!!failed}>{t('覆盖 {0} 个切换方向', web.directions)}
          {!!web.inspections?.length && <> · {t('另有 {0} 条路径核对明细', web.inspections.length)}</>}
          {' · '}{t('浏览器实测通过 {0}/{1} 条路径', passed, ids.length)}
          {!!failed && <> · {t('{0} 条失败', failed)}</>}
          {passed + failed < ids.length && <> · {t('{0} 条尚未执行', ids.length - passed - failed)}</>}
        </p> : <p className="meta">{t(table.issues.length ? '补齐规则后再生成验收路径' : '仅检查规格，尚未绑定浏览器操作')}</p>}
        {table.issues.length > 0 && <ul>{table.issues.map((issue, index) => <li key={index}>
          <span data-pending>{t(issues[issue.kind])}</span>
          <span>{selection(table, issue.when)}
            {!!issue.fields.length && <> · {issue.fields.map(label).join(' / ')}</>}
            {!!issue.rows.length && <> · {t('涉及规则行 {0}', issue.rows.join(', '))}</>}
          </span>
        </li>)}</ul>}
        {table.cases.length > 0 && <details className="disclosure">
          <summary>{t('查看各组合的预期结果和依据')}<Icon name="down" className="toggle"/></summary>
          <table aria-label={titles.get(table.feature) ?? table.feature}>
            <thead><tr><th scope="col">{t('组合')}</th>
              {[...table.inputs, ...table.outputs].map(key => <th scope="col" key={key}>{label(key)}</th>)}
              <th scope="col">{t('依据')}</th>
            </tr></thead>
            <tbody>{table.cases.map(({ when, then, sources, amountOrder }, index) => <tr key={index}>
              <th scope="row">{table.inputs.every(k => columns[k].initial === when[k]) ? t('初始组合') : t('组合 {0}', index + 1)}</th>
              {table.inputs.map(key => <td key={key} data-label={label(key)}>{t(when[key] ? '已选中' : '未选中')}</td>)}
              {table.outputs.map(key => <td key={key} data-label={label(key)}>
                <strong>{expected(then[key], columns[key].currency)}</strong>
              </td>)}
              <td className="meta" data-label={t('依据')}>{sources.join(' / ')}
                {amountOrder && <div>{t('按 {0} 中金额的先后顺序核对', sources[0])} · {amountOrder.map(label).join(' → ')}</div>}
              </td>
            </tr>)}</tbody>
          </table>
        </details>}
      </section>;
    })}
  </article>;
}
