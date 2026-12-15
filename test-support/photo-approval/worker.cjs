// Deterministic responses for the CLI boundary. The worker owns the plan,
// comparison, Git history, builds, browser sessions and delivery decisions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { focus, studies, reading, comparisons, decision } = require('../visual-studies.mjs');
const { approvalTrial, op } = require('../approval-trial.mjs');
const { ballot } = require('../audience-ballot.mjs');

const base = join(__dirname, '../..');
const flag = key => process.argv[process.argv.indexOf(key) + 1];
const read = name => fs.readFileSync(name, 'utf8');
const source = name => read(join(__dirname, name));
const write = (name, value) => fs.writeFileSync(name, typeof value === 'string' ? value : JSON.stringify(value));
const save = (name, value) => write('.appfoundry/' + name, value);
const prompt = read(0);
const fields = JSON.parse(read(flag('--output-schema'))).properties;
const data = () => JSON.parse(prompt.split('Request data:\n').at(-1));
const answer = { summary: 'Photos', questions: [] };
const cases = ['approve-once', 'private', 'photo-ui', 'web-i18n-product'];
const command = name => JSON.stringify(join(base, 'node_modules/.bin/', name));
const page = 'src/approved/queue.jsx';
const addInstructions = jsx => jsx.replace('</h1>',
  '</h1><p>{en ? "Review one photo at a time." : "每次审核一张照片。"}</p>');

function integration() {
  write('.gitignore', 'node_modules/\ndist/\ntest-results/\n');
  write('AGENTS.md', 'Run npm run build and npm run browser.');
  write('README.md', 'Run npm ci and npm run build. Serve dist over HTTP.');
  write('lint.config.mjs', 'export default [{rules:{"no-debugger":"error","no-eval":"error","no-unused-vars":"error"}}];');
  write('build.mjs', `import {build} from ${JSON.stringify(pathToFileURL(require.resolve('esbuild')).href)};
    import {copyFile} from 'node:fs/promises';
    await build({entryPoints:['src/main.jsx'],outfile:'dist/app.js',jsx:'automatic',bundle:true,
      nodePaths:[${JSON.stringify(join(base,'node_modules'))}]});
    await copyFile('src/index.html','dist/index.html');`);
  const pkg = { name: 'photo-approval', version: '1.0.0' };
  write('package.json', { ...pkg, type: 'module', scripts: {
    build: 'node build.mjs', lint: command('eslint') + ' --config lint.config.mjs src/photos.js',
    typecheck: command('tsc') + ' --noEmit --skipLibCheck --target ES2022 --allowJs --checkJs src/photos.js',
    browser: 'node browser.test.mjs',
  } });
  write('package-lock.json', { ...pkg, lockfileVersion: 3, packages: { '': pkg } });
  fs.mkdirSync('tests/appfoundry', { recursive: true });
  const chromium = pathToFileURL(require.resolve('playwright').replace('index.js', 'index.mjs')).href;
  write('tests/appfoundry/web-e2e.mjs', source('web-e2e.mjs').replace("'playwright'", JSON.stringify(chromium)));
  write('browser.test.mjs', source('browser.mjs'));
  const visualSnapshots = ['zh', 'en'].flatMap(locale => ['desktop', 'narrow'].map(viewport => ({
    pageId: 'queue', locale, viewport, path: 'test-results/appfoundry/' + locale + '-' + viewport + '.png',
  })));
  save('checks.json', { version: 1, install: [{ cwd: '.', manager: 'npm' }], checks: [
    { id: 'lint', cwd: '.', kind: 'lint', script: 'lint', ruleFiles: ['lint.config.mjs'] },
    { id: 'types', cwd: '.', kind: 'typecheck', script: 'typecheck' },
    { id: 'build', cwd: '.', kind: 'build', script: 'build' },
    { id: 'browser', cwd: '.', kind: 'web-e2e', script: 'browser', testFiles: ['browser.test.mjs'],
      flowIds: ['approve'], caseIds: cases, visualSnapshots },
  ] });
}

function respond() {
  if (fs.existsSync('.appfoundry/reference/pending.png')) {
    const images = process.argv.flatMap((arg, i) => arg === '--image' ? [process.argv[i + 1]] : []);
    const isAuthor = prompt.includes('AppFoundry prototype stage');
    if (isAuthor || ((fields.pages || fields.edits) && fields.css) || fields.observations) {
      const context = isAuthor ? data() : JSON.parse(prompt.trim().split('\n\n').at(-1));
      const [ref] = context.pageReferences.entries;
      assert.deepEqual(ref.targets, [{ pageId: 'queue', features: ['approve-photo'] }]);
      assert.ok(images[ref.attachment - 1].endsWith('/reference/pending.png'));
      assert.equal(ref.attachment, fields.observations ? context.captures.length + 1 : 1);
    } else if (fields.firstSeen || fields.reviews) {
      assert.ok(images.every(path => !path.endsWith('/pending.png')));
    }
  }
  if (fields.trials) {
    assert.equal(flag('--sandbox'), 'read-only');
    const { proposal } = approvalTrial();
    proposal.route = '/';
    proposal.steps.push(op('reload', '', ''), op('text', 'status', 'Pending', '1'));
    return { trials: [proposal] };
  }
  if (fields.edits && fields.css) {
    assert.equal(flag('--sandbox'), 'read-only');
    const { modules } = JSON.parse(prompt.trim().split('\n\n').at(-1));
    assert.deepEqual(modules.map(m => m.pageId), ['queue']);
    const edits = modules[0].lines.filter(line => line.includes('article')).map(row => {
      const from = Number(row.split(' ')[0]);
      const replacement = row.slice(row.indexOf(' ') + 1).replace('<article key={row.key}>',
        '<details key={row.key} open={row.state === "pending"}><summary>{row.label}</summary>').replace('</article>', '</details>');
      return { pageIds: ['queue'], from, to: from, replacement };
    });
    assert.equal(edits.length, 2);
    return { edits, css: 'details{padding:16px;border:1px solid #789}summary{padding:10px}' };
  }
  if (fields.pages && fields.css) {
    assert.equal(flag('--sandbox'), 'read-only');
    const jsx = source('queue.jsx').replace('<article key={row.key}>',
      '<details key={row.key} open={row.state === "pending"}><summary>{row.label}</summary>').replace('</article>', '</details>');
    return { pages: [{ pageId: 'queue', jsx }], css: 'details{padding:16px;border:1px solid #789}summary{padding:10px}' };
  }
  if (fields.reviews && fields.tieBreak) {
    assert.equal(flag('--sandbox'), 'read-only');
    const labels = Object.keys(fields.reviews.properties);
    assert.deepEqual(labels, ['first', 'second']);
    assert.equal(process.argv.filter(arg => arg === '--image').length, 4);
    return ballot(labels, Object.keys(fields.reviews.properties.first.properties.ratings.properties));
  }
  if (fields.first && fields.second) {
    assert.equal(process.argv.filter(arg => arg === '--image').length, 4);
    const grade = { desktop: 'Selected label stays with action', narrow: 'Action remains visible',
      clarity: 5, continuity: 4, craft: 4, blocker: '' };
    return { first: grade, second: grade, winner: 'first', comparison: 'The first queue puts the pending item in focus.', distinct: true };
  }
  if (fields.firstSeen) return { ...reading, firstSeen: 'Photo', purpose: 'Review photos', nextAction: 'Approve' };
  if (fields.flowId) return { ...focus, flowId: 'approve', surface: 'product', audience: 'Editor',
    task: 'Review pending photos', copy: { title: 'Photo approvals', action: 'Approve', fact: 'Only the selected photo is approved' } };
  if (fields.A) return studies;
  if (fields.winner) return { ...decision, signature: 'Visible photo queue', nextSteps: 'Keep each decision with its photo' };
  if (fields.observations) {
    const context = JSON.parse(prompt.trim().split('\n\n').at(-1));
    if (context.audiences) {
      assert.match(prompt, /No static studies/);
      assert.equal(context.interactionChoices[0].signature, 'first crop marks');
    }
    return { observations: [{ pageId: 'queue', desktop: 'Queue rows', narrow: 'Visible actions' }],
      consistency: 'The count stays above the queue.', issues: [], comparisons: comparisons(context.readings) };
  }
  if (fields.reviewedCaseIds) {
    assert.ok(fields.revisionReview);
    assert.match(read(page), /approve\(row\)/);
    if (read(page).includes('#fefefe')) {
      return { summary: 'Count is nearly invisible on white.', reviewedCaseIds: cases, suggestions: [],
        findings: [{ kind: 'ui', criterionId: 'photo-ui', message: 'Restore contrast for the pending count.', previousId: null,
          evidencePath: page, line: read(page).split('\n').findIndex(line => line.includes('#fefefe')) + 1,
          screenshotPath: 'test-results/appfoundry/en-narrow.png' }],
        revisionReview: [{ id: 'queue', desktop: 'Unreadable count.', narrow: 'Unreadable count.',
          behavior: 'Only the selected photo changes.', blocker: true }] };
    }
    assert.match(prompt, /visual consistency decision/);
    assert.ok(read('.appfoundry/verification.json').includes('"visual-repair"'));
    return { summary: 'The repaired queue keeps the correct photo selected.', reviewedCaseIds: cases, findings: [], suggestions: [],
      revisionReview: [{ id: 'queue', desktop: 'The approved actions remain with each photo in both languages.',
        narrow: 'Both language versions keep the count and buttons visible.',
        behavior: 'The keyed callback changes only B after reload.', blocker: false }] };
  }
  if (prompt.includes('AppFoundry design stage')) {
    save('DESIGN.md', 'A compact photo queue with clear actions.');
    save('DESIGN-GUIDELINES.md', 'Keep the pending count visible.');
    save('design-tokens.json', { version: 1, color: { text: '#182130', accent: '#164DB0', background: '#FFFFFF' },
      typography: { family: 'system-ui', sizes: { body: 16 } }, spacing: { gap: 12 } });
  } else if (prompt.includes('AppFoundry screens stage')) {
    save('SCREENS.md', 'Approve pending photos in the review queue.');
    save('pages.json', { version: 1, ...(data().mode === 'incremental' && { changedPageIds: ['queue'] }),
      prototypeArt: { logo: null, visuals: [] }, pages: [
      { id: 'queue', title: 'Photo approvals', surface: 'product', route: '/', platform: 'web', primaryAction: '批准 B',
        states: ['default', 'approved', 'error'], flowIds: ['approve'],
        regions: [{ id: 'photos', question: 'Which photos are pending?', shows: ['photo'], actions: ['approve'] }],
        transitions: [{ id: 'approve-item', kind: 'local', trigger: 'Approve', region: 'photos', preserve: [],
          interrupt: 'One write per photo', reduced: 'Show new count', pattern: 'none', reason: 'Immediate update' }] },
    ] });
  } else if (prompt.includes('AppFoundry prototype stage')) {
    if (data().visualSelfReview) {
      if (data().mode === 'new' && data().webTasks?.tasks[0].market) assert.fail('Unnecessary draft revision');
      return { ...answer, regeneratedVisuals: [] };
    }
    if (data().mode === 'incremental') {
      save('prototype/queue.jsx', addInstructions(read('.appfoundry/prototype/queue.jsx')));
      return { ...answer, logoRequested: false, visualAssets: [] };
    }
    if (data().prototypeDraft) {
      assert.equal(data().prototypeDraft.feedback, 'approve failed at operation step 2');
      assert.equal(read('.appfoundry/prototype/queue.jsx'), source('queue.jsx'));
      assert.equal(read('.appfoundry/prototype/_styles.css'), 'main{display:none}');
      assert.ok(!fs.existsSync('.appfoundry/prototype/images.json'));
      assert.ok(!fs.existsSync('.appfoundry/visual-review.json'));
    }
    fs.mkdirSync('.appfoundry/prototype', { recursive: true });
    save('prototype/_styles.css', 'body{margin:0;padding:24px;font:18px system-ui;background:white;color:#182130}main{max-width:720px;margin:auto}nav,article,details{display:flex;align-items:center;gap:1rem}article{justify-content:space-between;border-top:1px solid #738394;padding:20px 0}button{padding:14px 20px;color:#fff;background:#164DB0;border:0}h1{font-size:26px}');
    save('prototype/queue.jsx', data().prototypeDraft
      ? 'import { Name } from "./_components.jsx";\n' + source('queue.jsx').replaceAll('strong>', 'Name>')
      : source('queue.jsx'));
    return { ...answer, logoRequested: false, visualAssets: [] };
  } else if (prompt.includes('AppFoundry contracts stage')) {
    save('INTERFACES.md', 'Save only the selected photo to browser storage.');
    save('ACCEPTANCE.md', 'Approve a photo, check storage and recover from a quota failure.');
    save('implementation.json', { version: 1, frontend: ['src'], backend: [] });
    save('openapi.json', { openapi: '3.1.0', info: { title: 'Local', version: '1' }, paths: {} });
    save('fixtures.json', { version: 1, operations: {} });
    save('architecture.json', { version: 1, components: [{ id: 'queue', type: 'web', responsibility: 'Review photos' }],
      targets: [{ platform: 'web', componentId: 'queue', workspace: '.', stack: 'React', build: 'npm run build', deployment: 'static' }],
      adapters: [], decisions: [{ id: 'storage', decision: 'Browser storage', rationale: 'Single device' }],
      uiSurfaces: [{ platform: 'web', surface: 'product', entryFile: 'src/main.jsx', tokenSource: 'src/approved/theme.css' }] });
    save('acceptance.json', { version: 1, cases: cases.map((id, i) => ({
      id, kind: ['functional', 'security', 'ui', 'ui'][i], flowIds: ['approve'], platform: 'web',
      steps: ['Open the queue', 'Approve a pending photo'], facts: { result: true },
      ...(i === 0 && { featureIds: ['approve-photo'] }),
      expected: ['Approval persists', 'No remote requests', 'No overflow', 'In-place language switch'][i],
    })) });
  } else if (prompt.includes('AppFoundry frontend stage')) {
    if (data().mode === 'incremental') {
      assert.equal(data().retainedPages.files[0].file, page);
      assert.match(read(page), /aria-labelledby="photo-title"/);
      assert.doesNotMatch(read(page), /Review one photo/);
      write(page, addInstructions(read(page)));
      return answer;
    }
    assert.equal(read(page), read('.appfoundry/prototype/queue.jsx'));
    for (const file of ['main.jsx', 'photos.js']) write('src/' + file, source(file));
    write('src/index.html', '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
    // Regress the binding, while keeping the count, feedback and first render identical.
    write(page, read(page).replace('() => approve(row)', '() => approve(runtime.records[slot])')
      .replace('<output ', '<output style={{color:"#fefefe"}} '));
  } else if (prompt.includes('AppFoundry integration stage')) {
    integration();
  } else if (prompt.includes('AppFoundry debug stage')) {
    assert.deepEqual(data().webRepair.trialIds, ['approve']);
    if (data().visualRepair) {
      const [permit] = data().visualRepair.pages;
      assert.equal(permit.file, page);
      assert.deepEqual(permit.criteria, ['photo-ui']);
      write(page, 'import "./queue.repair.css";\n' + read(page).replace(' style={{color:"#fefefe"}}', ''));
      write(permit.stylesheet, permit.scope + ' { output { color: #182130; font-weight: 700 } }');
      write('tests/appfoundry/visual-repair.mjs', `import { start } from './web-e2e.mjs';
        export { shutdown } from './web-e2e.mjs';
        export function openVisual({locale,viewport,reducedMotion}) {return start(locale,viewport,reducedMotion);}`);
      return answer;
    }
    assert.match(read(page), /approve\(runtime.records\[slot\]\)/);
    write(page, read(page).replace('() => approve(runtime.records[slot])', '() => approve(row)')
      .replace('data-af-page="queue"', 'data-af-page="queue" aria-labelledby="photo-title"')
      .replace('<h1>', '<h1 id="photo-title">'));
  } else if (prompt.includes('AppFoundry delivery stage')) {
    save('DELIVERY.md', 'Run npm ci and npm run build. Serve dist over HTTP.');
  } else throw Error('Unexpected request ' + prompt.slice(0, 140));
  return answer;
}

write(flag('--output-last-message'), respond());
