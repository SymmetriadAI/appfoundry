// Deterministic author/reviewer responses for isolated worker tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const output = process.argv[process.argv.indexOf('--output-last-message') + 1];
const result = { summary: '本地启动', questions: [] };
if (input.includes('Review the requirements only')) {
  assert.ok(process.argv.includes('read-only'));
  const data = JSON.parse(input.split('Input: ').at(-1));
  assert.equal(data.product, fs.readFileSync('.appfoundry/PRODUCT.md', 'utf8'));
  assert.deepEqual(data.brief, JSON.parse(fs.readFileSync('.appfoundry/brief.json', 'utf8')));
  result.checked = data.sourceLedger.map(item => item.id);
  if (input.includes('binding acceptance probe')) {
    result.probes = [{source:'idea-1', feature:'copy-setup', steps:['禁用剪贴板权限','复制命令'],expected:'页面选中了完整的启动命令'}];
  }
  assert.match(data.webLocalization, /fall back to zh-CN/);
  result.omissions = fs.readFileSync('.appfoundry/PRODUCT.md', 'utf8').includes('手动复制') ? [] : ['补全手动复制'];
  if (data.idea.includes('复核补问') && data.conversation.length === 1) {
    result.questions = [{ id: 'duplicate-copy', text: '重复复制时应该显示什么？' }];
  }
} else {
  const data = JSON.parse(input.split('Request data:\n').at(-1));
  assert.match(data.featureModel, /version=2/);
  assert.match(data.webLocalization, /fall back to zh-CN/);
  if (data.validationFailure) {
    for (const file of ['.appfoundry/PRODUCT.md', '.appfoundry/brief.json']) {
      assert.equal(data.localInputs.sources[file], fs.readFileSync(file, 'utf8'));
    }
  }
  const decisions = { duplicates: { source: 'default', value: '重复复制相同的命令' } };
  const scoped = data.domainInventory?.profile === 'custom';
  const conversation = data.conversation.slice(Number(scoped));
  if (conversation.length) {
    assert.equal(data.previousDraft.flows[0].features[0].id, 'copy-setup');
    decisions.failure = { source: 'confirmed', value: conversation[0].answers[0].answer };
  }
  const brief = { version: 2, audiences: [{ id: 'developer', name: '开发者', needs: ['本地启动'] }],
    flows: [{ id: 'local-start', platform: 'web', audienceId: 'developer', trigger: '打开介绍页',
      steps: ['通过页内锚点转到安装区', '复制命令'], success: '获得安装命令', edgeCases: ['系统剪贴板不可用'],
      features: [{ id: 'copy-setup', title: '复制命令', kind: 'action', needs: [1], steps: [1, 2], edges: [1],
        expected: '获得命令文本', page: { id: 'landing', route: '/', states: ['default', 'setup'] }, decisions }] }] };
  if (scoped) {
    brief.scope = { profile: 'custom', items: { install: { status: 'included', feature: 'copy-setup' } } };
    const page = brief.flows[0].features[0].page;
    page.entry = { role: 'link', state: 'default', name: '本地启动', within: { role: 'main' } };
    page.controls = [{ role: 'link', state: 'default', name: '查看工作流程', within: { role: 'main' } }];
  }
  const revision = conversation[1]?.answers[0].answer;
  if (data.idea.includes('复核补问') && revision) assert.deepEqual(data.previousReviewOmissions, ['补全手动复制']);
  const product = '# AppFoundry 落地页\n在本机获取启动命令。' +
    (data.validationFailure ? '剪贴板不可用时选中文本以便手动复制。' : '') + (revision ?? '');
  if (revision) decisions.duplicates = { source: 'confirmed', value: revision };
  brief.assurance = { version: 1,
    links: [
      { source: 'idea-1', targets: ['copy-setup'] },
      ...(scoped ? [{ source: 'r1-a1-1', targets: ['copy-setup'] }] : []),
      ...(decisions.failure ? [{ source: scoped ? 'r2-a1-1' : 'r1-a1-1', targets: ['copy-setup.failure'] }] : []),
      ...(revision ? [{ source: scoped ? 'r3-a1-1' : 'r2-a1-1', targets: ['copy-setup.duplicates'] }] : []),
      ...Array.from({ length: 2 + Number(!!data.validationFailure) + Number(!!revision) },
        (_, i) => ({ source: 'prd-' + (i + 1), targets: ['copy-setup'] })),
    ],
    rules: [{ feature: 'copy-setup', entity: 'command', access: { developer: 'allow' },
      facts: { copied: true },
      exceptions: [{ edge: 1, expected: '选中命令便于手动复制', facts: { selected: true, feedback: 'manual' } }],
      checks: { duplicates: ['journey:again:copied'], failure: ['edge:1:selected'], 'risk-feedback': ['edge:1:feedback'] },
      journeys: [{ id: 'again', actor: 'developer', given: ['copy'], event: 'copy', outcome: 'accept',
        effects: { clipboard: 'write' }, facts: { copied: true } }], effects: { clipboard: 'write' } }],
  };
  fs.mkdirSync('.appfoundry', { recursive: true });
  fs.writeFileSync('.appfoundry/brief.json', JSON.stringify(brief));
  fs.writeFileSync('.appfoundry/PRODUCT.md', product);
}
fs.writeFileSync(output, JSON.stringify(result));
