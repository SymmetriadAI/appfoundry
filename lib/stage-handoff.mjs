import { usesModelVisuals } from './catalog.mjs';
import { moduleManifest } from './module-handoff.mjs';
import { requirementSummary } from './requirements.mjs';
import { conceptMode, selectedStudies } from './landing-concepts.mjs';
import { isNewCheckMappingError, loadChecks, validateDraftNpmLocks, validateProtectedChecks } from './stage-checks.mjs';
import { assert, paths, readJSON, within } from './stage-files.mjs';
import { preflightPath, wireBrowserPreflight, writeBrowserPreflight } from './project-browser-preflight.mjs';
import { planPaths, sealStagePlan, verifyFreeze } from './stage-plan.mjs';
import { scenarioCode, usesScenarios } from './scenario-plan.mjs';
import { usesExperience } from './web-experience.mjs';
import { ReactEntryError, validateReactReuse, validateSurfaceImplementation } from './stage-ui.mjs';
import { usesReactPrototype } from './react-prototype.mjs';
import { prototypeTargets } from './stage-prototype.mjs';
import { validateStaticCheckpoint } from './static-checkpoint.mjs';
import { validateInterfaces, validateScreens, validateTokens } from './stage-validation.mjs';
import { usesWebDesignContract } from './web-design-contract.mjs';

async function validateDraft({ stage, cwd, run, staticCheckpoint, onEvent }, baseline) {
  switch (stage) {
    case 'design': {
      const { color } = await validateTokens(cwd, run, { draft: true });
      if (run.protocolVersion >= 34 && usesWebDesignContract(run)) {
        const missing = ['onAccent', 'focus'].filter(role => !color[role]);
        if (missing.length) await onEvent?.({ type: 'design-tokens',
          message: '未单独定义 ' + missing.join('、') + '，请在渲染后核对强调色文字与键盘焦点。' });
      }
      break;
    }
    case 'screens': {
      const screens = await validateScreens(cwd, run);
      if (usesModelVisuals(run) && conceptMode() === 'model' && screens.visualStudies !== undefined) {
        assert(screens.visualStudies?.runId === run.id, 'Use studyPlan.runId for visualStudies or remove the previous request.');
        selectedStudies(run, screens, prototypeTargets(screens, run.mode));
      }
      break;
    }
    case 'contracts':
      if (run.protocolVersion >= 2) {
        return sealStagePlan(cwd, run);
      }
      await validateInterfaces(cwd);
      break;
    case 'frontend':
      if (usesReactPrototype(run)) {
        await validateReactReuse(cwd, await readJSON(cwd, planPaths.architecture), await readJSON(cwd, paths.pages),
          await validateInterfaces(cwd), run);
      }
      break;
    case 'integration': {
      const manifest = await loadChecks(cwd, run);
      if (run.protocolVersion >= 12 && run.mode === 'new') await validateDraftNpmLocks(cwd, manifest);
      if (run.platforms.includes('web')) {
        await writeBrowserPreflight(cwd);
        await wireBrowserPreflight(cwd, manifest);
      }
      await within(cwd, 'AGENTS.md');
      if (staticCheckpoint) await validateStaticCheckpoint(cwd);
      await validateSurfaceImplementation(cwd, run);
      if (run.protocolVersion >= 2) await verifyFreeze(cwd, run, { checks: true });
      break;
    }
    case 'debug':
      if (run.platforms.includes('web') && baseline.files.has(preflightPath)) {
        await wireBrowserPreflight(cwd, await loadChecks(cwd, run));
      }
      await validateProtectedChecks(cwd, run, baseline);
      if (run.protocolVersion >= 2) await verifyFreeze(cwd, run, { checks: true });
      break;
  }
}

async function repairRequest({ stage, run, cwd, signal }, baseline, error) {
  if (signal?.aborted) throw error;
  const { message } = error;
  if (stage === 'contracts') return { type: 'contract-repair', message: '正在修正接口产物：' + message, prompt: message };
  if (stage === 'design' || stage === 'screens') {
    if (!usesWebDesignContract(run)) throw error;
    return { type: 'design-repair', message, prompt: message };
  }
  // Never ask for a repair against changed inputs. Debug may only correct
  // the mapping of an appended test, leaving all protected checks intact.
  if (!(run.protocolVersion >= 12)) throw error;
  if (stage === 'frontend' && error instanceof ReactEntryError) {
    await verifyFreeze(cwd, run);
    return { type: 'frontend-repair', message, prompt: message + ' Repair the real router and leave the supplied page sources intact.' };
  }
  if (stage !== 'integration' && !(stage === 'debug' && isNewCheckMappingError(error, baseline))) throw error;
  await verifyFreeze(cwd, run);
  const instruction = stage === 'debug'
    ? 'Correct the additional test mapping. Keep all old checks and tests intact and preserve the new coverage.'
    : 'Correct the integration draft without dropping tests or reducing coverage.';
  return { type: stage + '-repair', message, prompt: instruction + ' ' + message };
}

function contractOutput(run, plan) {
  const files = [];
  const checkpointPaths = [];
  const output = { checkpointPaths };
  if (!plan) return { files, output };
  output.result = { planDigest: plan.digest };
  output.stageGraph = plan.stageGraph;
  if (plan.moduleFiles) files.push([moduleManifest, '业务模块与验收计划']);
  if (plan.requirements) {
    output.requirements = requirementSummary(plan.requirements);
    files.push([paths.requirements, '功能追踪与状态路径']);
    if (run.platforms.includes('web')) checkpointPaths.push(paths.featureProbe);
    if (usesScenarios(run)) files.push([paths.scenarioPlan, '可执行验收场景']);
  }
  if (usesScenarios(run)) checkpointPaths.push(...scenarioCode(run));
  if (plan.trialFiles) checkpointPaths.push(...plan.trialFiles);
  if (plan.visualFiles) checkpointPaths.push(...plan.visualFiles);
  if (usesExperience(run) && plan.acceptance.interactions?.length) checkpointPaths.push(paths.motionAudit);
  if (plan.landingMotion) {
    files.push([plan.landingMotion[0], '公开页面动效计划']);
    checkpointPaths.push(...plan.landingMotion.slice(1));
  }
  if (plan.moduleFiles) checkpointPaths.push(...plan.moduleFiles.slice(1));
  return { files, output };
}

// Publish checkpoint metadata only after the complete handoff succeeds.
export async function validateHandoff(context, baseline, generate) {
  const { stage, run, cwd, onEvent } = context;
  let plan, response;
  // Snapshot validation precedes case coverage. Keep the same draft when
  // fixing one gate exposes a different error, with a bounded retry budget.
  const limit = stage === 'integration' && run.protocolVersion >= 25 ? 3 : 1;
  const attempted = new Set();
  for (;;) {
    try {
      plan = await validateDraft(context, baseline);
      break;
    } catch (error) {
      if (attempted.size >= limit || attempted.has(error.message)) throw error;
      const { type, message, prompt } = await repairRequest(context, baseline, error);
      attempted.add(error.message);
      await onEvent?.({ type, message });
      ({ response } = await generate(prompt));
      const label = stage === 'contracts' ? 'contract' : stage;
      assert(!response.questions.length, 'Unexpected questions from ' + label + ' repair.');
    }
  }
  if (stage === 'contracts') return { response, ...contractOutput(run, plan) };
  if (stage === 'debug') return { response, revisions: await validateSurfaceImplementation(cwd, run) };
  if (stage === 'integration') {
    const checkpointPaths = ['AGENTS.md'];
    if (run.platforms.includes('web')) checkpointPaths.push(preflightPath, '.appfoundry/browser-preflight.d.cts');
    return { response, output: { checkpointPaths } };
  }
  return { response };
}
