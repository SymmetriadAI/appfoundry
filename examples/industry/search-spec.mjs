import { traceRequirements } from '../../lib/requirements.mjs';
import { compileScenarios } from '../../lib/scenario-plan.mjs';

// A complete v2 request for the existing design catalog. The application
// supplies the browser driver. The template supplies one reviewed history.
export function searchSpec() {
  const idea = '按关键词和页面类型组合筛选设计案例，详情链接刷新后恢复查询、筛选和案例，无匹配时显示空结果并能清空关键词重新搜索';
  const productMarkdown = '案例检索取关键词和页面类型的交集，打开详情并刷新后恢复原案例及结果列表，无匹配时显示提示并允许清空关键词重试';
  const decisions = {
    empty: '显示无匹配案例的提示', filters: '页面类型与关键词取交集并在详情重载后恢复',
    reset: '清空关键词后保留页面类型', failure: '未命中时允许清空关键词重试',
  };
  const targets = Object.keys(decisions).map(key => 'find-case.' + key);
  const feature = { id: 'find-case', title: '组合筛选设计案例', kind: 'search',
    expected: '从详情链接恢复查询和筛选条件并得到相同结果',
    needs: [1], steps: [1,2], edges: [1],
    page: { id: 'cases', route: '/design-library.html', states: ['default','empty'] },
    decisions: Object.fromEntries(Object.entries(decisions).map(([key, value]) => [key, { source: 'confirmed', value }])) };
  const brief = { version: 2, audiences: [{ id: 'reader', market: 'toc', name: '个人设计师', needs: ['找回已筛选的任务案例'] }],
    flows: [{ id: 'browse', audienceId: 'reader', platform: 'web', trigger: '进入全部任务案例',
      steps: ['组合搜索与筛选', '从链接重新打开案例'], success: feature.expected,
      edgeCases: ['没有符合条件的案例，显示空态并清空关键词重试'], features: [feature] }],
    assurance: { version: 1, links: [{ source: 'idea-1', targets }, { source: 'prd-1', targets }],
      rules: [{ feature: feature.id, entity: 'case', access: { reader: 'allow' }, effects: {},
        facts: { intersection: true }, exceptions: [{ edge: 1, expected: '显示空态并可恢复',
          facts: { hits: 0, feedback: 'empty', 'can-reset': true } }],
        checks: { empty: ['edge:1:hits'], filters: ['success:intersection'], reset: ['edge:1:can-reset'],
          failure: ['edge:1:feedback'], 'risk-feedback': ['edge:1:feedback'] } }] },
  };
  return { platforms: ['web'], market: 'toc', idea, productMarkdown, revision: 1, brief,
    flowSelections: [{ feature: 'find-case', id: 'search-restore-context' }] };
}

export function searchPlan(run, brief) {
  const acceptance = { cases: [{ id: 'browse-design-cases', platform: 'web', kind: 'functional', flowIds: ['browse'],
    featureIds: ['find-case'], facts: { 'detail-opened': true } }] };
  return compileScenarios(run, brief, traceRequirements(brief, run, acceptance), acceptance);
}
