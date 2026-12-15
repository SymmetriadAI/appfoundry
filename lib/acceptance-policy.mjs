export function hasReviewScreens(artifacts, attempt) {
  return artifacts.some(file => !file.draft && file.stage === 'prototype' && file.kind === 'image'
    && (file.stageAttempt === attempt || file.stageAttempt === undefined && attempt === 1)
    && /^\.appfoundry\/prototype\/[a-z0-9-]+-(desktop|tablet|narrow|native)(-en)?\.(png|preview\.jpg)$/.test(file.path));
}
export function waitingForScope(stage, result) {
  return stage === 'discovery' && Boolean(result.questions?.length || result.requirementsReview);
}

export function requiresPrototypeReview(run, stage, result) {
  return stage === 'prototype' && result.prototypeGate === true && run.reviewGates?.includes('prototype');
}

export function requiresDirectionReview(run, stage, result) {
  return stage === 'design' && run.protocolVersion >= 34 && run.reviewGates?.includes('direction') &&
    !run.directionReview && Boolean(result.directionOptions);
}

export function hasDirectionImages(artifacts, attempt, candidate) {
  return candidate.images.length >= 2 && candidate.images.every(path => artifacts.some(file =>
    !file.draft && file.stage === 'design' && file.kind === 'image' && file.stageAttempt === attempt && file.path === path));
}

export function prototypeBudget(run) {
  const review = run.prototypeReview;
  const revisionLimit = run.protocolVersion >= 34 ? 3 : 1;
  const revisionCount = review?.revisionCount ?? Number(Boolean(review?.revisionUsed));
  return { revisionCount, revisionLimit };
}

function conflictingReport(report) {
  return report?.infrastructure || report?.passed === false ||
    report?.commandsPassed === false || report?.review?.passed === false;
}

export function validateStageResult(stage, result) {
  if (!result || typeof result.summary !== 'string' || (stage === 'verify' && typeof result.passed !== 'boolean')) {
    throw new Error('阶段未返回有效的执行结果。');
  }
  if (waitingForScope(stage, result)) {
    const { questions } = result;
    if (!Array.isArray(questions) || questions.length > 15 ||
        questions.some(q => !q || typeof q.id !== 'string' || !q.id || typeof q.text !== 'string' || !q.text.trim()) ||
        new Set(questions.map(q => q.id)).size !== questions.length) {
      throw new Error('需求澄清返回了无效的问题列表。');
    }
  }
  if (stage === 'verify' && result.passed && conflictingReport(result.result)) {
    throw new Error('验收结论与命令或独立审查结果不一致。');
  }
}

export function verificationDecision(run, result, at) {
  const report = {
    ...result.result, stageAttempt: run.stages.verify.attempt,
    passed: result.passed, summary: result.summary, at,
  };
  // Keep the last independent findings through a command-only failure.
  const previousReview = report.review?.inputDigest ? undefined :
    run.reviewPolicy && run.verification?.review?.findings?.length ? run.verification.review : run.previousReview;
  const action = report.passed ? 'pass' :
    report.infrastructure || run.repairCount >= run.maxRepairs ? 'stop' : 'repair';
  return { report, previousReview, action };
}

function currentAttempt(verify, report) {
  // Older reports have no attempt number. They must postdate this attempt.
  return report.stageAttempt === undefined
    ? Date.parse(report.at ?? report.recordedAt ?? '') >= Date.parse(verify.startedAt ?? '')
    : report.stageAttempt === verify.attempt;
}

export function canDeliver({ stages: { verify }, verification: report }) {
  return verify.status === 'succeeded' && report?.passed === true &&
    !conflictingReport(report) && currentAttempt(verify, report);
}

export function canExtendRepair(run) {
  const { verification: report, stages: { verify }, maxRepairs, repairCount } = run;
  if (verify.status !== 'failed' || report?.passed !== false || report.infrastructure ||
      !Number.isSafeInteger(maxRepairs) || !Number.isSafeInteger(repairCount + 1) || repairCount < maxRepairs) return false;
  return currentAttempt(verify, report);
}
