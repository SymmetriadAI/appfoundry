import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyModules } from '../../lib/module-handoff.mjs';
import { assertEntryImports } from '../../lib/stage-ui.mjs';
import { assemble, digest, outputs } from './contract.mjs';
import { order } from './generate.mjs';
import { checks } from './criteria.mjs';
import { isolated } from './runtime.mjs';

export function validateChecks(report, cases) {
  const expected = [...Object.values(checks), ...cases.map(s => 'HTTP ' + s.input.event)];
  const actual = [...report.passed, ...report.failures.map(f => f.name)];
  assert(actual.every(name => expected.includes(name)) && new Set(actual).size === actual.length,
    'Unrecognized or duplicate acceptance evidence');
  if (!report.failures.length) assert.deepEqual(actual.sort(), expected.sort(), 'Incomplete acceptance evidence');
}

export async function verify(root, id, index, output = root) {
  if (!order.includes(id) || !Number.isSafeInteger(index) || index < 0) throw new Error('Invalid trial');
  const dir = join(root, id, String(index));
  const info = JSON.parse(await readFile(join(dir, 'generation.json')));
  const cwd = await mkdtemp(join(output, 'check-'));
  try {
    const [market, variant] = id.split('-');
    const plan = await assemble(cwd, market, variant === 'on', info.contract ?? 1);
    assert.equal(info.id, id);
    assert.equal(info.index, index);
    assert.equal(info.promptHash, digest(plan.prompt));
    assert.equal(info.specHash, plan.specHash);
    assert.equal(info.caseHash, plan.caseHash);
    for (const file of [...plan.files, 'cases.json']) {
      assert.deepEqual(await readFile(join(cwd, file)), await readFile(join(dir, file)), 'Changed ' + file);
    }
    for (const file of Object.values(outputs)) {
      const bytes = await readFile(join(dir, file));
      assert.equal(digest(bytes), info.sources[file].sha256);
      await writeFile(join(cwd, file), bytes);
    }
    const suite = [];
    for (const file of ['accept.mjs', 'criteria.mjs']) {
      const code = await readFile(new URL('./' + file, import.meta.url));
      await writeFile(join(cwd, file), code);
      suite.push(code);
    }
    const { scenarios } = JSON.parse(await readFile(join(cwd, 'cases.json')));
    await cp(join(output, 'runtime/node_modules'), join(cwd, 'node_modules'), { recursive: true });
    const environment = JSON.parse(await readFile(join(output, 'environment.json')));
    const start = performance.now();
    const check = await isolated(cwd, async runner => {
      assert.equal(runner.details.imageId, environment.imageId);
      assert.equal(runner.details.network, 'none');
      const failures = [];
      try {
        await verifyModules(cwd, plan.run, true);
        if (variant === 'on') {
          await assertEntryImports(cwd, { entryFile: 'adapter.mjs' }, '.', ['appfoundry-kit/v1/http.adapter.mjs'], true);
          await assertEntryImports(cwd, { entryFile: 'server.mjs' }, '.', ['appfoundry-kit/v1/postgres.mjs'], true);
        }
      } catch (error) {
        failures.push({ name: 'Check production module bindings and imports', detail: error.message.slice(0, 180) });
      }
      const result = await runner.execute('node', ['accept.mjs'], { cwd, timeout: 90000 });
      if (result.code !== 0) throw new Error('Incomplete check: ' + result.stderr.slice(-950));
      const report = JSON.parse(result.stdout.trim().split('\n').at(-1));
      validateChecks(report, scenarios);
      failures.push(...report.failures);
      return { suiteHash: digest(Buffer.concat(suite)), imageId: environment.imageId, passed: report.passed,
        failures: failures.map(f => f.name), diagnostics: failures };
    });
    check.ms = Math.round(performance.now() - start);
    const path = output === root ? join(dir, 'check.json') : join(output, id + '-' + index + '.json');
    await writeFile(path, JSON.stringify(check, null, 2));
    console.log(id, index, check.passed.length, 'passed', check.ms, 'ms', check.failures);
    return { ...info, check };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
