#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL } from '../lib/catalog.mjs';
import { conceptMode } from '../lib/landing-concepts.mjs';
import { loadProjectEnvironment } from '../lib/runtime.mjs';
import {
  BENCHMARK_CASES, buildComparisonGallery, evalProtocol, evalStageEfforts, inspectPromptBudget, runLandingEvalCase, stageSlice,
} from '../lib/landing-eval.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const defaultOutputRoot = resolve(repoRoot, 'test-results', 'landing-eval');

function parseArgs(argv) {
  const opts = {
    cases: null,
    label: 'exp',
    from: 'design',
    to: 'prototype',
    seed: null,
    model: DEFAULT_MODEL.model,
    effort: DEFAULT_MODEL.effort,
    stageEfforts: {},
    selfReview: true,
    parallel: 2,
    out: defaultOutputRoot,
    dryRun: false,
    rebuildGallery: false,
    listCases: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--rebuild-gallery') opts.rebuildGallery = true;
    else if (arg === '--list-cases') opts.listCases = true;
    else if (arg === '--cases') opts.cases = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--label') opts.label = next();
    else if (arg === '--from') opts.from = next();
    else if (arg === '--to') opts.to = next();
    else if (arg === '--seed') opts.seed = next();
    else if (arg === '--protocol') opts.protocolVersion = Number(next());
    else if (arg === '--model') opts.model = next();
    else if (arg === '--effort') opts.effort = next();
    else if (arg === '--no-self-review') opts.selfReview = false;
    else if (arg === '--stage-effort') {
      for (const pair of next().split(',')) {
        const match = /^([a-z]+)=([a-z]+)$/.exec(pair.trim());
        if (!match || Object.hasOwn(opts.stageEfforts, match[1])) throw new Error(`Invalid or repeated stage effort: ${pair}`);
        opts.stageEfforts[match[1]] = match[2];
      }
    }
    else if (arg === '--parallel') opts.parallel = Math.max(1, Number.parseInt(next(), 10) || 1);
    else if (arg === '--out') opts.out = resolve(next());
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function printHelp() {
  console.log(`AppFoundry Fast Web UI & Landing Pipeline Eval Harness

Usage:
  npm run eval:landing -- [options]

Fast iteration modes:
  1. Zero-LLM prompt & byte-budget check (<1s):
     npm run eval:landing -- --dry-run

  2. Fast design -> prototype sweep across Landing & Product UI cases (uses ${DEFAULT_MODEL.model}/${DEFAULT_MODEL.effort} by default):
     npm run eval:landing -- --cases appfoundry-devtool,ops-approval-workbench,solstice-roasters --label v8-subject

  3. Controlled single-stage A/B replay from an existing checkpoint:
     npm run eval:landing -- --seed test-results/landing-eval/<prev-run>/repo --from prototype --label proto-tweak

  4. Rebuild side-by-side HTML comparison gallery:
     npm run eval:landing -- --rebuild-gallery

Options:
  --cases <a,b>       Comma-separated benchmark cases (${Object.keys(BENCHMARK_CASES).join(', ')})
  --label <name>      Short label for this pipeline variant (shown in compare.html)
  --from <stage>      Start stage: design | screens | prototype (default: design)
  --to <stage>        End stage: design | screens | prototype (default: prototype)
  --seed <repoDir>    Reuse an earlier eval repo (auto-checks out tag before --from)
  --protocol <33|34>  Compare design pipelines. Replays keep their seed protocol.
  --model <id>        Codex model ID (default: ${DEFAULT_MODEL.model})
  --effort <level>    Reasoning effort: low | medium | high | xhigh (default: ${DEFAULT_MODEL.effort})
  --stage-effort <s=e,...>  Override stages, e.g. design=high,screens=medium,prototype=xhigh
  --no-self-review    Capture and audit the first prototype draft without a model refinement pass
  Study requests are model-selected. APPFOUNDRY_VISUAL_CONCEPT=0 disables them.
  --parallel <n>      Max benchmark cases to run concurrently (default: 2)
  --out <dir>         Output directory (default: test-results/landing-eval)
  --dry-run           Check prompt budgets, truncation & stage plan without calling Codex
  --rebuild-gallery   Regenerate compare.html from existing runs
  --list-cases        List built-in benchmark cases
`);
}

async function runPool(items, concurrency, fn) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function main() {
  loadProjectEnvironment();
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.listCases) {
    for (const item of Object.values(BENCHMARK_CASES)) {
      console.log(`- ${item.id} [${item.category}]: ${item.title}`);
    }
    return;
  }
  if (opts.rebuildGallery) {
    const { galleryPath, count } = await buildComparisonGallery(opts.out);
    console.log(`Rebuilt comparison gallery with ${count} runs: ${galleryPath}`);
    return;
  }

  const stages = stageSlice(opts.from, opts.to);
  const protocol = evalProtocol(opts.protocolVersion, opts.from);
  const efforts = evalStageEfforts(stages, opts.effort, opts.stageEfforts);
  const cases = opts.cases ?? [opts.seed ? undefined : 'appfoundry-devtool'];
  if (!cases.length || (opts.seed && cases.length > 1)) throw new Error('Select one case per seed checkpoint.');
  const budget = await inspectPromptBudget();
  if (opts.dryRun) {
    const mode = !protocol ? 'from seed' : stages.includes('prototype') && protocol < 34 ? conceptMode() : 'off';
    console.log('Protocol: ' + (protocol ?? 'from seed'));
    console.log('Workflow: relaxed | landing references before prototype: ' + mode);
    if (stages.includes('design')) console.log('Optional landing study before A/B/C HTML rendering: ' + conceptMode());
    if (protocol >= 34) console.log('Review: audience-specific selection and targeted repairs. Effort caps: focus medium, first impression low.');
    console.log('Design references come from local examples and approved sources.');
    if (budget.contentBytes && stages.includes('design')) console.log('content-plan: read-only before design, editorial guide ' + budget.contentBytes + 'B');
    console.log('Web landing skills (7 stages, excluding optional lookup): ' + budget.webLandingSkillBytes + 'B');
    console.log('=== Prompt & Skill Budget Audit (Zero-LLM) ===');
    for (const [stage, info] of Object.entries(budget.landing)) {
      console.log(`  landing-page-design [${stage}]: ${info.bytes}B ${info.truncated ? 'TRUNCATED!' : 'OK'}`);
    }
    for (const [stage, list] of Object.entries(budget.uiSkills)) {
      for (const item of list) {
        console.log(`  ui-skill [${stage}/${item.skill}]: ${item.bytes}B ${item.truncated ? 'TRUNCATED!' : 'OK'}`);
      }
    }
    console.log(`\nPlanned cases: ${cases.join(', ') || 'from seed'} | stages: ${JSON.stringify(efforts)} | model: ${opts.model} | prototype self-review: ${opts.selfReview}`);
    if (budget.anyTruncated) {
      console.error('ERROR: At least one prompt/skill reference was truncated!');
      process.exitCode = 1;
    } else {
      console.log('✓ All prompts & skills fit cleanly with zero truncation.');
    }
    return;
  }

  if (budget.anyTruncated) {
    throw new Error('Aborting eval: one or more design prompts/skills are truncated. Run with --dry-run to inspect.');
  }

  const manifests = await runPool(cases, opts.parallel, (caseId) => runLandingEvalCase({
    caseId,
    label: opts.label,
    protocolVersion: opts.protocolVersion,
    fromStage: opts.from,
    toStage: opts.to,
    seedDir: opts.seed,
    model: opts.model,
    effort: opts.effort,
    stageEfforts: opts.stageEfforts,
    selfReview: opts.selfReview,
    outputRoot: opts.out,
    repoRoot,
    onLog: (line) => console.log(line),
  }));

  const { galleryPath, count } = await buildComparisonGallery(opts.out);
  console.log('\n=== Eval Summary ===');
  for (const m of manifests) {
    if (m.readability.errors || m.motion?.audit?.errors || m.visualMediumAligned === false) process.exitCode = 1;
    const motionSummary = m.motion?.audit
      ? `motion=${m.motion.audit.errors}e/${m.motion.audit.warnings}w`
      : 'motion=n/a';
    console.log(
      `  ${m.caseId} [${m.label}]: ${m.totalSeconds}s | style=${m.style?.styleId ?? 'n/a'} | medium=${m.visualMedium ?? 'auto'}${m.visualMediumAligned === false ? ' (MISMATCH)' : ''} | concepts=${m.concepts.length} | visuals=${m.visuals.length} | readability=${m.readability.errors}e/${m.readability.warnings}w | ${motionSummary}`,
    );
    if (m.concepts.length) console.log(`    reference PNGs, prompts and decisions: ${resolve(opts.out, m.repoDir, '..', 'concepts/index.json')}`);
    console.log(`    checkpoint repo (for --seed replay): ${resolve(opts.out, m.repoDir)}`);
  }
  console.log(`\nSide-by-side comparison gallery (${count} runs): ${galleryPath}`);
}

main().catch((error) => {
  console.error(error?.message ?? error);
  process.exitCode = 1;
});
