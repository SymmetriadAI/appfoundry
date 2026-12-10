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
  runnerSettings(t, { APPFOUNDRY_CHECK_RUNNER: undefined });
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
      image: 'appfoundry-playwright:configured', imageId, network: 'bridge',
    });
    const built = await runner.execute('npm', ['run', 'build'], { cwd: nested, timeout: 5000 });
    assert.equal(built.code, 3);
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
    assert.equal(args.filter(arg => arg === '--mount').length, 1);
    assert.equal(optionValue('--mount'), `type=bind,"source=${cwd}",target=/appfoundry/worktree`);
    assert.equal(optionValue('--workdir'), '/appfoundry/worktree/packages/web');
    assert.equal(optionValue('--pull'), 'never');
    assert.equal(optionValue('--network'), 'bridge');
    assert.equal(optionValue('--entrypoint'), '/bin/sh');
    assert.equal(optionValue('--user'), `${process.getuid()}:${process.getgid()}`);
    const homeVars = calls.filter(({ args }) => args[4] === 'run')
      .map(({ args }) => args.find(arg => arg.startsWith('HOME=')));
    assert.ok(homeVars.every(home => home === homeVars[0]));
    assert.match(homeVars[0], /^HOME=\/appfoundry\/worktree\/\.appfoundry-verifier-home-/);
    mountedHome = join(cwd, homeVars[0].split('/').at(-1));
    await access(mountedHome);
    assert.ok(args.includes('--read-only'));
    assert.ok(!args.includes('--privileged'));
    assert.deepEqual(args.slice(-3), ['npm', 'run', 'build']);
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
