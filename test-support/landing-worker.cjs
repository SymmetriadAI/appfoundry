// Deterministic Codex responses for the worker integration test only. All files, Git,
// package scripts and browser checks in the worktree use the actual landing page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const root = join(__dirname, '..');
const args = process.argv;
const flag = name => args[args.indexOf(name) + 1];
const prompt = fs.readFileSync(0, 'utf8');
if (prompt.includes('Plan landing content before visual design')) {
  assert.equal(flag('--sandbox'), 'read-only');
  assert.ok(!args.includes('image_generation'));
  fs.writeFileSync(flag('--output-last-message'), JSON.stringify({
    audience: '开发者', problem: '如何启动', position: '本地工作台', nextStep: '复制命令',
    sections: [{ id: 'setup', question: '如何在本地使用？', heading: '在本地启动', copy: '在仓库根目录执行启动命令。',
      source: '.appfoundry/brief.json', excerpt: '启动', treatment: '命令区' }],
  }));
  process.exit(0);
}
const images = args.filter(arg => arg === '--image').length;
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const result = { summary: 'Landing page fixture', questions: [] };
const schema = JSON.parse(fs.readFileSync(flag('--output-schema')));
const fields = schema.properties;
const { focus, responsiveStudies: studies, decision, reading, comparisons } = require('./visual-studies.mjs');
const write = (name, data) => fs.writeFileSync('.appfoundry/' + name, typeof data === 'string' ? data : JSON.stringify(data));
const cases = fs.existsSync('.appfoundry/acceptance.json')
  ? JSON.parse(fs.readFileSync('.appfoundry/acceptance.json')).cases.map(entry => entry.id) : [];
const trace = fs.existsSync('.appfoundry/feature-probe.mjs');
const data = () => JSON.parse(prompt.split('Request data:\n').at(-1));
const script = file => JSON.stringify(join(root, 'node_modules/.bin', file));
if (fields.firstSeen) {
  json(flag('--output-last-message'), reading);
  process.exit(0);
}
if (fields.reviews && fields.tieBreak) {
  assert.equal(flag('--sandbox'), 'read-only');
  const { references } = JSON.parse(prompt.trim().split('\n\n').at(-1));
  const calibration = references.flatMap(ref => [ref.image, ref.detailImage].filter(Boolean));
  assert.deepEqual(calibration, Array.from({ length: images - 6 }, (_, i) => i + 7));
  assert.equal(images, 6 + calibration.length);
  json(flag('--output-last-message'), require('./audience-ballot.mjs').studyBallot(fields));
  process.exit(0);
}
if (fields.flowId || fields.A || fields.winner || fields.observations) {
  assert.equal(flag('--sandbox'), 'read-only');
  const response = fields.flowId ? { ...focus, flowId: 'local-start', task: '找到启动命令',
    copy: { title: '本地启动', action: '复制命令', fact: '在本机获取启动命令' } } :
    fields.A ? studies : fields.winner ? decision :
    { observations: [{ pageId: 'landing', desktop: '命令在标题下方', narrow: '复制按钮在第二行' }], consistency: '标题和命令在两种语言下都能看到。', issues: [] };
  if (fields.artStudy) response.artStudy = { mode: 'interface', reason: 'Show the exact command.', prompt: '' };
  if (fields.comparisons) response.comparisons = comparisons(JSON.parse(prompt.trim().split('\n\n').at(-1)).readings)
    .map(item => fields.comparisons.items.properties.hierarchy ? { ...item, hierarchy: 'clear' } : item);
  json(flag('--output-last-message'), response);
  process.exit(0);
} else if (prompt.includes('AppFoundry design stage')) {
  write('DESIGN.md', 'Lead with the local setup guide.');
  write('DESIGN-GUIDELINES.md', 'Keep the command visible and selectable.');
  write('design-tokens.json', { version: 1, color: { background: '#ffffff', text: '#182130', accent: '#112299' },
    typography: { family: 'system-ui', sizes: { body: 16 } }, spacing: { gap: 12 } });
} else if (prompt.includes('AppFoundry screens stage')) {
  write('SCREENS.md', 'Local setup at #setup.');
  write('pages.json', { version: 1, prototypeArt: { logo: null, visuals: [] },
    pages: [{ id: 'landing', title: '启动', surface: 'landing', route: '/', platform: 'web', primaryAction: '本地启动',
      motionPlan: { steps: [], staticReason: 'Only an in-page anchor and a copy action.' },
      states: ['default', 'setup'], flowIds: ['local-start'] }] });
} else if (prompt.includes('AppFoundry prototype stage')) {
  if (data().visualSelfReview) {
    result.regeneratedVisuals = [];
  } else {
    fs.mkdirSync('.appfoundry/prototype', { recursive: true });
    write('prototype/_styles.css', '.quickstart{padding:24px;color:#182130;background:#fff;font:18px system-ui}.quickstart a{display:inline-block;padding:14px;color:#fff;background:#112299}');
    write('prototype/landing.jsx', 'export default function Landing({locale,setLocale}) {const en=locale==="en";return <><header><nav data-locale-switcher><button onClick={()=>setLocale("zh-CN")}>中文</button><button onClick={()=>setLocale("en")}>English</button></nav></header><main className="quickstart"><h1>AppFoundry</h1><p>{en?"Copy the command to start your local workbench":"复制命令，在本机启动工作台"}</p><a href="#setup" data-primary-action>{en?"Start locally":"本地启动"}</a><div id="setup"><code>npm ci --ignore-scripts</code></div></main></>}');
    Object.assign(result, { logoRequested: false, visualAssets: [] });
  }
} else if (prompt.includes('AppFoundry contracts stage')) {
  const { reviewCases = [] } = data();
  write('INTERFACES.md', 'Use navigator.clipboard, fall back to text selection.');
  write('ACCEPTANCE.md', 'Copy the command and test denied clipboard access.');
  write('implementation.json', { version: 1, frontend: ['src'], backend: [] });
  write('openapi.json', { openapi: '3.1.0', info: { title: 'Local', version: '1' }, paths: {} });
  write('fixtures.json', { version: 1, operations: {} });
  write('architecture.json', { version: 1, components: [{ id: 'local', type: 'web', responsibility: 'Show commands' }],
    targets: [{ platform: 'web', componentId: 'local', workspace: '.', stack: 'React', build: 'npm run build', deployment: 'static' }],
    adapters: [], decisions: [{ id: 'local', decision: 'Client only', rationale: 'No remote data' }],
    uiSurfaces: [{ platform: 'web', surface: 'landing', entryFile: 'src/main.jsx', tokenSource: 'src/approved/theme.css' }] });
  const task = { platform: 'web', flowIds: ['local-start'], steps: ['Open setup', 'Copy the command'], facts: { result: true } };
  write('acceptance.json', { version: 1, cases: [
    { ...task, kind: 'functional', id: 'local-start', featureIds: ['copy-setup'], expected: 'Complete command copied' },
    { ...task, kind: 'security', id: 'privacy', expected: 'Local requests only' },
    { ...task, kind: 'ui', id: 'ui-review', expected: 'No horizontal overflow', landing: { pageId: 'landing',
      signedOut: 'Public', widths: [390, 768, 1440], normalMotion: 'Immediate', reducedMotion: 'Immediate',
      primaryAction: { label: '本地启动', expected: 'Go to setup' } } },
    { ...task, kind: 'ui', id: 'web-i18n-landing', expected: 'English locale available' },
    ...reviewCases.map(entry => ({ ...entry, facts: { selected: true } })),
  ] });
} else if (prompt.includes('AppFoundry frontend stage')) {
  fs.cpSync(join(root, 'site/direct'), 'src', { recursive: true });
  fs.writeFileSync('src/main.jsx', 'import "./approved/theme.css"; import Landing from "./approved/landing"; import LocaleRoot from "./approved/LocaleRoot"; import { createRoot } from "react-dom/client"; createRoot(document.getElementById("start")).render(<LocaleRoot page={Landing}/>);');
  if (trace) {
    const html = fs.readFileSync('src/index.html', 'utf8')
      .replace('<main>', '<main data-af-page="landing">')
      .replace('id="copy-status"', 'id="copy-status" data-af-feature="copy-setup" data-af-state="setup"')
      .replace('class="primary"', 'class="primary" data-af-feature="copy-setup" data-af-state="default"')
      .replace('class="copy"', 'class="copy" data-af-feature="copy-setup" data-af-state="setup"');
    fs.writeFileSync('src/index.html', html);
    const script = fs.readFileSync('src/page.js', 'utf8')
      .replace('await navigator.clipboard.writeText(code.textContent);', "$&\n      delete status.dataset.afFeedback;")
      .replace('selection.addRange(range);', "$&\n      status.dataset.afFeedback = 'manual';");
    fs.writeFileSync('src/page.js', script);
  }
  const esbuild = require('esbuild');
  esbuild.buildSync({ entryPoints: ['src/main.jsx'], outfile: 'src/app.js', bundle: true, jsx: 'automatic',
    minify: true, nodePaths: [join(root, 'node_modules')] });
  fs.writeFileSync('src/start.html', '<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="./app.css"><div id="start"></div><script src="./app.js"></script></html>');
} else if (prompt.includes('AppFoundry backend stage')) {
  assert.deepEqual(data().ownedPaths, []);
} else if (prompt.includes('AppFoundry integration stage')) {
  if (data().staticCheckpoint) fs.cpSync('src', 'site', { recursive: true });
  fs.writeFileSync('AGENTS.md', 'Run npm run browser after npm run build.');
  if (fs.existsSync('.appfoundry/scenarios.json')) {
    fs.mkdirSync('tests/appfoundry', { recursive: true });
    fs.writeFileSync('tests/appfoundry/web-e2e.mjs', `
import assert from 'node:assert/strict';
import { chromium } from ${JSON.stringify(pathToFileURL(require.resolve('playwright').replace('index.js', 'index.mjs')).href)};
const browser = await chromium.launch();
export async function shutdown() { await browser.close(); }
export async function open({ caseId }) {
  const page = await browser.newPage({ locale: 'zh-CN', permissions: ['clipboard-read','clipboard-write'] });
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto(new URL('../../dist/index.html', import.meta.url).href);
  return {
    async given(action) {
      assert.equal(action, 'copy');
      await page.locator('.copy').first().click();
      await page.locator('#copy-status').filter({ hasText: '已复制' }).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.locator('.command code').first().innerText());
      await page.evaluate(() => navigator.clipboard.writeText(''));
      return true;
    },
    async step({ event, edge }) {
      const primary = page.locator('.primary');
      const loaded = await primary.isVisible();
      await primary.press('Enter');
      const entered = new URL(page.url()).hash === '#setup';
      if (edge) await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{ value:undefined }));
      const button = page.locator('.copy').first();
      const code = await page.locator('.command code').first().innerText();
      assert.match(code, /npm ci --ignore-scripts/);
      await button.click();
      const locator = page.locator('#copy-status');
      await locator.filter({hasText: edge ? '手动复制' : '已复制'}).waitFor({timeout:3000});
      const text = await page.evaluate(async fallback => fallback ? getSelection().toString() :
        navigator.clipboard.readText(), Boolean(edge));
      const copied = text.trim() === code.trim();
      assert(loaded && entered && copied);
      if (event === 'case') {
        if (caseId === 'review-probe-1') {
          await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{ value:undefined }));
          await button.click();
          return {locator,outcome:'accept',effects:{},facts:{selected:await page.evaluate(() => getSelection().toString())===code}};
        }
        if (caseId === 'web-i18n-landing') {
          await page.locator('#language').click();
          return {locator,outcome:'accept',effects:{},facts:{result:await page.locator('html').getAttribute('lang')==='en'}};
        }
        const result = caseId === 'ui-review' ? await page.evaluate(()=>document.body.scrollWidth<=innerWidth) :
          caseId === 'privacy' ? requests.every(url=>url.startsWith('file:')) : copied;
        return {locator,outcome:'accept',effects:{},facts:{result}};
      }
      if (edge) assert.doesNotMatch(await locator.innerText(), /已复制/);
      return { locator, outcome:edge?'exception':'accept', effects:edge?{}:{clipboard:'write'},
        facts:edge ? {selected:copied,feedback:(await locator.innerText()).includes('手动复制')?'manual':'other'} : {copied} };
    },
    close: () => page.close()
  };
}`);
  }
  fs.writeFileSync('.gitignore', 'node_modules/\ndist/\ntest-results/\n');
  fs.writeFileSync('README.md', 'Run npm run build. Serve dist/ with any static HTTP server.');
  fs.writeFileSync('lint.config.mjs', 'export default [{rules:{"no-debugger":"error","no-eval":"error","no-unused-vars":"error"}}];');
  fs.writeFileSync('build.mjs', 'import { cpSync } from "node:fs"; cpSync("src", "dist", {recursive:true});');
  const pkg = { name: 'foundry-test', version: '1.0.0' };
  json('package-lock.json', { ...pkg, lockfileVersion: 3, packages: { '': pkg } });
  json('package.json', { ...pkg, scripts: {
    lint: script('eslint') + ' --config lint.config.mjs src/page.js',
    typecheck: script('tsc') + ' --noEmit --skipLibCheck --target ES2022 --allowJs --checkJs src/page.js',
    build: 'node build.mjs',
    browser: 'node browser.test.mjs',
  } });
  const visualSnapshots = ['zh', 'en'].flatMap(locale => ['desktop', 'tablet', 'narrow'].map(viewport => ({
    pageId: 'landing', locale, viewport, path: 'test-results/appfoundry/' + locale + '-' + viewport + '.png', fullPage: true,
  })));
  json('.appfoundry/checks.json', { version: 1, install: [{ cwd: '.', manager: 'npm' }], checks: [
    { id: 'lint', cwd: '.', kind: 'lint', script: 'lint', ruleFiles: ['lint.config.mjs'] },
    { id: 'types', cwd: '.', kind: 'typecheck', script: 'typecheck' },
    { id: 'build', cwd: '.', kind: 'build', script: 'build' },
    { id: 'browser', cwd: '.', kind: 'web-e2e', script: 'browser', testFiles: ['browser.test.mjs'],
      flowIds: ['local-start'], caseIds: cases, visualSnapshots },
  ] });
  fs.writeFileSync('browser.test.mjs', `
import assert from 'node:assert/strict';

${trace ? "import { recordFeature } from './.appfoundry/feature-probe.mjs';" : ''}
import { chromium } from ${JSON.stringify(pathToFileURL(require.resolve('playwright').replace('index.js', 'index.mjs')).href)};
const browser = await chromium.launch();
try {
  for (const locale of ['zh','en']) for (const [viewport, width, height] of [['desktop', 1440, 900], ['tablet', 768, 1024], ['narrow', 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height }, locale: locale === 'zh' ? 'zh-CN' : 'en', reducedMotion: viewport === 'desktop' ? 'no-preference' : 'reduce' });
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.goto(new URL('dist/index.html', import.meta.url).href);
    assert.equal(await page.locator('html').getAttribute('lang'), locale === 'en' ? 'en' : 'zh-CN', 'web-i18n-landing');
    if (viewport !== 'tablet') {
      const bookmark = page.locator('button[data-book]').first();
      await bookmark.press('Enter');
      assert.equal(await bookmark.getAttribute('aria-pressed'), 'true');
      await bookmark.press('Enter');
      assert.equal(await bookmark.getAttribute('aria-pressed'), 'false');
      assert.ok(await bookmark.evaluate(button => button === document.activeElement));
    }
    await page.screenshot({ path: 'test-results/appfoundry/' + locale + '-' + viewport + '.png', fullPage: true, animations: 'disabled' });
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), 'ui-review');
    if (locale === 'zh') { ${trace ? "await recordFeature('local-start', page.locator('.primary'));" : ''} }
    await page.locator('.primary').press('Enter');
    assert.equal(new URL(page.url()).hash, '#setup', 'local-start');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value: undefined}));
    await page.locator('.copy').first().click();
    if (locale === 'zh') { ${trace ? "await recordFeature('local-start', page.locator('.copy').first());" : ''} }
    const selected = await page.evaluate(() => getSelection().toString());
    assert.match(selected, /npm ci --ignore-scripts/, 'local-start');
    assert.equal(selected.trim(), (await page.locator('.command code').first().innerText()).trim(), 'review-probe-1');
    assert.ok(requests.every(url => url.startsWith('file:')), 'privacy');
  }
} finally { await browser.close(); }
`);
} else if (prompt.includes('AppFoundry delivery stage')) {
  write('DELIVERY.md', 'Run npm ci and npm run build. Serve dist/ over HTTP.');
} else if (flag('--sandbox') === 'read-only') {
  assert.ok(images >= 6);
  assert.ok(JSON.parse(fs.readFileSync(flag('--output-schema'))).required.includes('suggestions'));
  const repaired = fs.readFileSync('src/page.css', 'utf8').includes('outline-offset: 5px');
  delete result.questions;
  result.reviewedCaseIds = [...cases];
  if (prompt.includes('review-custom-install')) {
    const { reviewCases } = JSON.parse(fs.readFileSync('.appfoundry/requirements.json'));
    assert.equal(reviewCases[0].id, 'review-custom-install');
    result.reviewedCaseIds.push('review-custom-install');
  }
  if (JSON.parse(fs.readFileSync(flag('--output-schema'))).required.includes('contentReview')) {
    assert.match(prompt, /LANDING-CONTENT.md/);
    result.contentReview = [{ id: 'setup', observation: '本地启动区展示完整命令。', blocker: false }];
  }
  result.suggestions = ['建议补充演示视频。'];
  result.findings = repaired ? [] : [{
    kind: 'ui', criterionId: 'ui-review', evidencePath: 'src/page.css', line: 1,
    screenshotPath: 'test-results/appfoundry/zh-narrow.png', message: 'Test-only focus repair.',
  }];
} else if (prompt.includes('AppFoundry debug stage')) {
  assert.equal(images, 1);
  fs.appendFileSync('src/page.css', '\n.actions :focus-visible { outline-offset: 5px; }\n');
} else {
  throw new Error('Unexpected invocation ' + prompt.slice(-550));
}
json(flag('--output-last-message'), result);
