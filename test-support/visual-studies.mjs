// Deterministic model responses for exercising worker-owned browser rendering and adjudication.
export const focus = {
  flowId: 'evaluate-and-start-local', surface: 'landing', audience: '工程师', task: '检查本地启动和验收结果',
  firstLook: '独立审查的结论', searchTerms: 'developer tools API documentation',
  copy: { title: '检查和交付', action: '查看本机启动', fact: '独立审查仍有 8 项阻塞' },
};

function layout(css) {
  return '<style>body{font:18px system-ui;padding:5vw}main{padding:24px;background:#183452;color:#fff;min-height:220px}' +
    'button{padding:12px 20px} @media(min-width:700px){' + css + '}</style>' +
    '<header><h1>{{title}}</h1><button>{{action}}</button></header>' +
    '<main data-work><h2>{{fact}}</h2><code>npm start</code></main>';
}

export const studies = {
  A: layout('body{display:grid;grid-template-columns:1fr 1fr}'),
  B: layout('body{display:flex;flex-direction:row-reverse;justify-content:space-between}main{width:60%}'),
  C: layout('header{text-align:center;padding:70px 0}main{min-height:320px}'),
};

// Keep the original same-narrow variants for regression tests. New worker
// runs also exercise genuinely different small-screen compositions.
export const responsiveStudies = {
  A: studies.A,
  B: studies.B.replace('</style>', '@media(max-width:699px){body{display:flex;flex-direction:column-reverse;gap:1rem}}</style>'),
  C: studies.C.replace('</style>', '@media(max-width:699px){header{text-align:center;padding:32px 0}main{min-height:300px}}</style>'),
};

export const decision = {
  signature: '命令行和醒目的操作入口', winner: 'B', distinct: true, comparison: 'B 的终端与启动入口并列，任务关系更清楚。', nextSteps: '保留大块终端和紧凑的操作区。',
  reviews: Object.fromEntries(['A', 'B', 'C'].map((key, i) => [key, {
    scores: { composition: 4, hierarchy: 4, craft: 4, identity: i === 1 ? 5 : 3, fit: 4 },
    desktop: ['标题与终端均分页面', '终端占左侧大半', '标题居中，终端在下方'][i],
    narrow: '窄屏终端位于按钮下方', weakness: '可缩小标题上方留白', blocker: '',
  }])),
};

export const reading = { firstSeen: '命令', purpose: '本地开发', nextAction: '复制', recognizableDetail: '终端' };
export function comparisons(readings) {
  return readings.map(({ path }) => ({ path, comparison: '命令和目标一致', signatureEvidence: '保留终端', verdict: 'aligned' }));
}
