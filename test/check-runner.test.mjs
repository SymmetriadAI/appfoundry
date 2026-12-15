import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { CheckInfrastructureError, createCheckRunner } from '../lib/check-runner.mjs';

const web = { platforms: ['web'] };
const imageId = 'sha256:' + 'a'.repeat(64);

function runnerSettings(t, entries) {
  for (const [key, value] of Object.entries(entries)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

async function temp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'appfoundry-check-runner-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('host verifier executes real commands in the supplied working directory', async (t) => {
  runnerSettings(t, { APPFOUNDRY_CHECK_RUNNER: 'host' });
  const cwd = await temp(t);
  const abort = new AbortController();
  const runner = await createCheckRunner({ cwd, run: web, env: { CI: '1' }, signal: abort.signal });
  try {
    assert.equal(runner.kind, 'host');
    const result = await runner.execute(process.execPath, [
      '-e', 'require("node:fs").writeFileSync("evidence.txt", process.env.CI); process.exitCode = 3',
    ], { cwd, timeout: 5000 });
    assert.equal(await readFile(join(cwd, 'evidence.txt'), 'utf8'), '1');
    assert.equal(result.code, 3);
    abort.abort(new Error('verification cancelled'));
    await assert.rejects(runner.execute(process.execPath, ['--version'], { cwd, timeout: 5000 }), /verification cancelled/);
  } finally {
    await runner.close();
  }
});

test('disposable host services are per test command and keep credentials out of command output', async t => {
  runnerSettings(t, { APPFOUNDRY_CHECK_RUNNER: 'host' });
  const cwd = await temp(t);
  const seen = [];
  const openHostServices = async context => {
    assert.equal(context.cwd, cwd);
    seen.push(context.id);
    return {
      env: { CI: '0', SHOP_DATABASE_URL: 'postgres://shop:isolated-password@localhost/db', SHOP_KEY: 'temporary-secret' },
      close() { seen.push('closed'); },
    };
  };
  const runner = await createCheckRunner({ cwd, run: web, env: { CI: '1' }, openHostServices });
  const execute = (kind, script) => runner.execute(process.execPath, ['-e', script], { cwd, kind, id: kind, timeout: 5000 });
  for (const kind of ['install', 'lint', 'build', 'typecheck']) {
    const check = await execute(kind, 'console.log(typeof process.env.SHOP_KEY)');
    assert.equal(check.stdout.trim(), 'undefined');
  }
  const check = await execute('scenario', `
    console.log(process.env.CI, process.env.SHOP_DATABASE_URL);
    console.error(new URL(process.env.SHOP_DATABASE_URL).password, process.env.SHOP_KEY);
    process.exitCode = 2;
  `);
  assert.equal(check.code, 2);
  assert.equal(check.stdout.trim(), '1 [redacted]');
  assert.equal(check.stderr.trim(), '[redacted] [redacted]');
  await assert.rejects(runner.execute(join(cwd, 'missing'), [], {
    cwd, kind: 'backend', id: 'backend', timeout: 5000,
  }), /ENOENT/);
  const performance = await execute('performance', 'console.log(typeof process.env.SHOP_DATABASE_URL)');
  assert.equal(performance.stdout.trim(), 'string');
  const task = await execute('web-task', 'console.log(typeof process.env.SHOP_DATABASE_URL)');
  assert.equal(task.stdout.trim(), 'string');
  assert.deepEqual(seen, ['scenario', 'closed', 'backend', 'closed', 'performance', 'closed', 'web-task', 'closed']);
  await runner.close();
});

test('service provisioning errors are infrastructure failures and Docker rejects host service configuration', async t => {
  runnerSettings(t, { APPFOUNDRY_CHECK_RUNNER: 'host' });
  const cwd = await temp(t);
  const run = async openHostServices => {
    const runner = await createCheckRunner({ cwd, run: web, env: {}, openHostServices });
    return runner.execute(process.execPath, ['--version'], { kind: 'web-e2e', cwd, timeout: 5000 });
  };
  const infrastructure = error => error instanceof CheckInfrastructureError && !error.message.includes('private');
  const fail = () => { throw Error('private'); };
  await assert.rejects(run(fail), infrastructure);
  await assert.rejects(run(() => ({ env: {}, close: fail })), infrastructure);
  let closed = false;
  await assert.rejects(run(() => ({ env: { PORT: 123 }, close() { closed = true; } })), infrastructure);
  assert(closed);
  process.env.APPFOUNDRY_CHECK_RUNNER = 'docker';
  await assert.rejects(run(fail), /APPFOUNDRY_CHECK_RUNNER=host/);
});

test('Docker verifier pins a local image, keeps worktree isolation, and cleans a timed-out command', {
  skip: !process.getuid?.(),
}, async (t) => {
  runnerSettings(t, {
    APPFOUNDRY_CHECK_RUNNER: 'docker',
    APPFOUNDRY_CHECK_DOCKER_IMAGE: 'appfoundry-playwright:configured',
    APPFOUNDRY_CHECK_DOCKER_NETWORK: 'bridge',
    DOCKER_CONFIG: '/private/docker-settings',
  });

  const directory = await temp(t);
  const cwd = await realpath(directory) + '/worktree,blue';
  const commands = join(directory, 'calls.jsonl');
  await mkdir(cwd);
  const nested = join(cwd, 'packages', 'web');
  await mkdir(nested, { recursive: true });
  await symlink(directory, join(cwd, 'outside'), 'dir');
  // Record the argument boundaries of the Docker client subprocess independently of a daemon.
  const fixture = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(commands)}, JSON.stringify({args, env: Object.keys(process.env)}) + '\\n');
if (args[0] === 'context') {
  console.log('unix:///var/run/docker.sock');
} else if (args[4] === 'image') {
  console.log(${JSON.stringify(imageId)});
} else if (args[4] === 'run') {
  if (args.at(-1) === 'slow') setTimeout(() => {}, 30_000);
  if (args.at(-1) === 'tool-missing') {
    console.error('APPFOUNDRY_DOCKER_TOOL_MISSING: npm');
    process.exitCode = 127;
  } else if (args.at(-1) !== 'slow') {
    console.log('build output');
    process.exitCode = 3;
  }
}
`;
  await writeFile(join(directory, 'docker'), fixture, { mode: 0o700 });

  const env = {
    PATH: [directory, process.env.PATH].join(delimiter),
    APPFOUNDRY_TOKEN: 'worker-secret',
    SUPABASE_SECRET_KEY: 'supabase-secret',
  };
  const runner = await createCheckRunner({ cwd, run: web, env });
  let calls;
  let mountedHome;
  try {
    assert.deepEqual(runner.details, {
      image: 'appfoundry-playwright:configured', imageId, network: 'none', installNetwork: 'bridge',
    });
    const built = await runner.execute('npm', ['run', 'build'], { cwd: nested, timeout: 5000 });
    assert.equal(built.code, 3);
    await runner.execute('npm', ['ci', '--ignore-scripts'], { cwd, install: true, timeout: 5000 });
    await assert.rejects(runner.execute('npm', ['run', 'build'], {
      cwd: join(cwd, 'outside'), timeout: 5000,
    }), CheckInfrastructureError);
    await assert.rejects(runner.execute('npm', ['tool-missing'], {
      cwd, timeout: 5000,
    }), CheckInfrastructureError);
    await assert.rejects(runner.execute('npm', ['run', 'slow'], { cwd, timeout: 400 }), /exceeded/);

    calls = (await readFile(commands, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls[0].args, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    assert.equal(calls[0].env.includes('DOCKER_CONFIG'), true);
    for (const { args, env: passed } of calls.slice(1)) {
      assert.equal(passed.includes('APPFOUNDRY_TOKEN'), false);
      assert.equal(passed.includes('SUPABASE_SECRET_KEY'), false);
      assert.equal(passed.includes('DOCKER_CONFIG'), false);
      assert.deepEqual(args.slice(2, 4), ['--host', 'unix:///var/run/docker.sock']);
    }
    const { args } = calls.find(({ args }) => args[4] === 'run');
    const optionValue = (flag) => args[args.indexOf(flag) + 1];
    assert.equal(args.filter(arg => arg === '--mount').length, 2);
    assert.equal(optionValue('--mount'), `type=bind,"source=${cwd}",target=/appfoundry/worktree`);
    assert.equal(optionValue('--workdir'), '/appfoundry/worktree/packages/web');
    assert.equal(optionValue('--pull'), 'never');
    assert.equal(optionValue('--network'), 'none');
    assert.equal(optionValue('--entrypoint'), '/bin/sh');
    assert.equal(optionValue('--user'), `${process.getuid()}:${process.getgid()}`);
    const homeVars = calls.filter(({ args }) => args[4] === 'run')
      .map(({ args }) => args.find(arg => arg.startsWith('HOME=')));
    assert.ok(homeVars.every(home => home === homeVars[0]));
    assert.equal(homeVars[0], 'HOME=/appfoundry/home');
    const homeMount = args.find(arg => arg.endsWith(',target=/appfoundry/home'));
    mountedHome = homeMount.split('source=')[1].split(',target=')[0];
    for (const flag of ['--pids-limit', '--memory', '--cpus', '--memory-swap']) assert.ok(args.includes(flag));
    await access(mountedHome);
    assert.ok(args.includes('--read-only'));
    assert.ok(!args.includes('--privileged'));
    assert.deepEqual(args.slice(-3), ['npm', 'run', 'build']);
    assert.ok(!args.some(arg => arg.startsWith('npm_config_fetch_')));
    const install = calls.find(c => c.args[4] === 'run' && c.args.at(-1) === '--ignore-scripts').args;
    assert.ok(install.includes('npm_config_fetch_timeout=30000'));
    assert.ok(install.includes('npm_config_maxsockets=6'));
    assert.deepEqual(install.slice(-3), ['npm', 'ci', '--ignore-scripts']);
    assert.ok(args.includes(imageId));
    const timeout = calls.find(({ args }) => args.at(-1) === 'slow').args;
    const cleanup = calls.find(({ args }) => args[4] === 'container').args;
    assert.deepEqual(cleanup.slice(4), ['container', 'rm', '--force', timeout[timeout.indexOf('--name') + 1]]);
  } finally {
    await runner.close();
  }
  await assert.rejects(access(calls[1].args[1]), { code: 'ENOENT' });
  await assert.rejects(access(mountedHome), { code: 'ENOENT' });
});

test('native and invalid network configurations surface as infrastructure failures', async (t) => {
  runnerSettings(t, {
    APPFOUNDRY_CHECK_RUNNER: 'docker',
    APPFOUNDRY_CHECK_DOCKER_IMAGE: 'appfoundry-playwright:configured',
    APPFOUNDRY_CHECK_DOCKER_NETWORK: 'host',
  });
  const cwd = await temp(t);
  await assert.rejects(createCheckRunner({ cwd, run: { platforms: ['web', 'mobile'] }, env: {} }),
    { constructor: CheckInfrastructureError, message: /APPFOUNDRY_CHECK_RUNNER=host/ });
  await assert.rejects(createCheckRunner({ cwd, run: web, env: {} }),
    { constructor: CheckInfrastructureError, message: /none 或 bridge/ });
});
