// Browser-facing types for .appfoundry/openapi.json. Older records may omit
// evidence and execution metadata added after their original publication.
export const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type Effort = typeof efforts[number];
export type Model = { model: string; effort: Effort };
export type Models = Record<string, Model>;
export type Mode = 'new' | 'incremental';
export const markets = ['auto', 'tob', 'toc', 'mixed'] as const;
export type Market = typeof markets[number];
export type Platform = 'web' | 'mobile';
type FactValues = Record<string, string | number | boolean>;
export type DecisionTable = {
  feature: string; inputs: string[]; outputs: string[]; combinations: number; unique: number;
  columns: Record<string, { label?: string; initial?: boolean; currency?: string }>;
  cases: { when: Record<string, boolean>; then: Record<string, boolean | string | number | null>; sources: string[]; amountOrder?: string[] }[];
  issues: { when: Record<string, boolean>; kind: 'gap' | 'incomplete' | 'overlap' | 'conflict'; fields: string[]; rows: number[] }[];
  web?: { directions: number; journeys: string[]; inspections?: string[] };
};
export type WebObservation = {
  step: number; read: 'value' | 'text' | 'amount' | 'editable' | 'checked' | 'date' | 'itemCount'; label?: string; currency?: 'CNY' | 'USD' | 'EUR';
} & ({ action: 'capture'; as: string } | { action: 'assert'; source: string;
  expected?: boolean | string | number | null;
  expect: { column?: string; fact?: string; plus?: string; sameAs?: string; history?: string; edge?: number } });
export type RunStatus = 'queued' | 'running' | 'waiting' | 'failed' | 'completed' | 'cancelled';
export type StageStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped';
export type Stage = { id: string; label: string; description?: string };
export type StageGraph = {
  stages: { id: string; requires: string[] }[];
  onVerificationFailure?: { stage: string; next: string };
};
export type StageState = {
  status: StageStatus; attempt?: number; summary?: string | null; model?: Model;
  startedAt?: string | null; finishedAt?: string | null;
};
type Question = { id: string; text: string };
type Answer = { id: string; answer: string };
export type RunEvent = { id?: string; at: string; stage?: string; type: string; message: string };
export type Artifact = { id: string; stage: string; stageAttempt?: number; draft?: boolean; path: string; label?: string; kind?: string; createdAt?: string };
export type ArtifactContent = { mime: string; filename: string; encoding: 'utf8' | 'base64'; content: string };
export type WorkerHeartbeat = { online: boolean; lastSeen: string | null };
export type RunSummary = {
  market?: Market;
  resolvedMarket?: Market;
  pendingRequirements?: boolean;
  assignedWorker?: WorkerHeartbeat;
  id: string; title: string; mode: Mode; platforms: Platform[]; status: RunStatus;
  createdAt: string; updatedAt: string; currentStage: string | null; repoPath?: string | null;
};
export type TaskReplay = { id: string; width: number; passed: boolean; step?: number; steps?: number; records?: boolean;
  reordered?: boolean; phase?: 'session' | 'initial' | 'operation' | 'records' | 'cleanup' };
type WebTaskPlan = {
  tasks: { id: string; actor: string; roles: ('narrative' | 'explore' | 'operate')[]; pageIds: string[]; goal: string;
    market?: 'toc' | 'tob' | 'auto'; exploration?: 'visual' | 'interaction' | 'preserve' }[];
  groups: { id: string; taskIds: string[]; pageIds: string[] }[];
  trialIds?: string[];
  prototypeAttempt?: number;
  comparisons?: ({ id: string;
    sheets: { id: string; width: number; view: 'first' | 'second' | 'final'; path: string }[] } & (
      { mode: 'replay' } | { mode?: undefined; winner: 'first' | 'second'; comparison: string; signature?: string;
        totals?: Record<'first' | 'second', { score: number; eligible: boolean }> }
    ))[];
  repair?: { affected: { taskIds: string[]; global: boolean; resources: string[] };
    attempts: { complete: boolean; infrastructure: boolean; taskIds: string[];
      scenarios?: { passed: string[]; failed: string[]; missing: string[] } }[] };
};
export type Run = RunSummary & {
  protocolVersion?: number;
  webTasks?: WebTaskPlan;
  modulePlan?: {
    market: Market; waves: string[][];
    modules: { id: string; profiles?: string[]; cases: { id: string; market: Market; platform: Platform; featureIds: string[] }[] }[];
  };
  requirementsPolicy?: number;
  specification?: { digest: string; revision: number; acceptedAt: string };
  requirementsReview?: {
    revision: number; digest: string; productMarkdown: string; brief: unknown;
    ledger: { id: string; text: string; question?: string; targets?: string[]; excluded?: string; supersededBy?: string }[];
    changed?: string[];
  };
  requirements?: {
    version: 2; pending: number; omissions?: string[];
    ruleCoverage?: { linked: number; missing: number; excluded: number };
    decisionTables?: DecisionTable[];
    webOutcomes?: {
      features: number; unmapped: string[]; unvisited: string[]; noComparison: string[];
      compared: { feature: string; checks: { journey: string; step: number;
        kind: 'table' | 'sameAs' | 'literal' | 'delta' | 'fact' | 'appeared' | 'disappeared' | 'transfer' | 'transition'
          | 'records' | 'openRecord' | 'removeRecord' | 'reload' }[] }[];
    };
    webHandoffs?: { id: string; entity: string; source: string;
      legs: { journey: string; identity: string; actor: string; feature: string }[] }[];
    webCoverage?: {
      features: number; withControls: number; missingFeatures: string[];
      controls: number; inJourneys: number; unvisited: string[];
      journeys: { id: string; owner: string; locale: 'en' | 'zh-CN'; controls: string[];
        absences?: { step: number; controls: string[] }[]; inactive?: boolean;
        table?: string; actions?: string[]; toggles?: { step: number; key: string; checked: boolean }[];
        observations?: WebObservation[];
        collections?: { step: number; source: string; match: 'contains' | 'exact' | 'ordered'; empty?: string;
          differBy?: [string, string]; items: { id: string; fields: string[]; dateDescription?: string }[] }[];
        recordActions?: { step: number; action: 'openRecord' | 'removeRecord'; source: string; record: string; fresh?: string }[];
        reloads?: { step: number; source: string; repeat: number }[];
        transitions?: { step: number; feature: string; source: string; from: string; to: string; event: string; model?: 'page';
          before: number; change: 'appeared' | 'disappeared' | 'changed' }[] }[];
    };
    industry?: { id: string; market: 'tob' | 'toc'; sector: string; challenge: string;
      status: 'linked' | 'missing' | 'excluded'; feature?: string; refs?: string[]; reason?: string }[];
    scope?: { profile: string; items: {
      id: string; label: string; status: 'open' | 'answered' | 'included' | 'excluded';
      feature?: string; reason?: string; evidence?: string;
    }[] };
    entryCases?: { id: string; feature: string; route: string; state: string; role: string;
      name: string; names?: Partial<Record<'en' | 'zh-CN', string>>;
      within?: { role: string; name?: string } | { role: string; name?: string }[];
      transfer?: { feature: string; state: string; carry: { key: string }[] };
      destination?: { pageId: string; route: string } }[];
    reviewCases?: { id: string; feature: string; challenge: string }[];
    rows: {
      id: string; title: string; platform: Platform; flowId: string; actor: string; expected: string;
      resolved: number; required: number; transitions: number; caseIds?: string[]; operationId?: string;
      page?: { id: string; route: string; states: string[];
        journeys?: { id: string; steps: { action: string }[] }[] };
      decisions: Record<string, { source: 'confirmed' | 'fact' | 'default' | 'excluded' | 'na' | 'open'; value: string; evidence?: string }>;
      scenarioCount?: number;
      ruleCoverage?: { linked: Record<string, string[]>; missing: string[]; excluded: Record<string, string> };
      rule?: {
        entity: string; access: Record<string, 'allow' | 'deny'>; effects: Record<string, 'keep' | 'remove' | 'write' | 'notify'>;
        facts?: FactValues; webFacts?: Record<string, { source: string; value: string | number | boolean; currency?: string }>;
        journeys?: { id: string; facts: FactValues }[];
        exceptions: { edge: number; expected: string; facts?: FactValues }[]; counterparts?: Record<string, { feature?: string; excluded?: string }>;
      };
    }[];
  };
  stageGraph?: StageGraph;
  idea?: string; workspace?: string | null; baseCommit?: string | null;
  checkpoint?: string | null; deliveryCommit?: string | null; finalizingDelivery?: boolean; models?: Models;
  stages?: Record<string, StageState>; questions?: Question[]; answers?: Answer[];
  conversation?: { questions: Question[]; answers: Answer[] }[]; events?: RunEvent[]; artifacts?: Artifact[];
  directionReview?: {
    attempt: number; recommended: Direction; choice?: Direction; comparison: string;
    candidates: { id: Direction; eligible: boolean; score: number; signature: string; blocker: string; nextSteps: string; images: string[] }[];
  };
  prototypeReview?: { attempt: number; revisionUsed: boolean; revisionCount?: number; revisionLimit?: number; approved?: boolean };
  error?: string | null; repairCount?: number; maxRepairs?: number;
  verification?: {
    coverage?: { layer: 'web-e2e' | 'native-e2e' | 'backend'; expected: number; passed: number; complete: boolean;
      journeys?: { id: string; status: 'passed' | 'failed' | 'unrun'; step?: number; reason?: string }[];
      handoffs?: { id: string; width: number; status: 'passed' | 'failed' | 'unrun'; leg?: number;
        reason?: 'identity' | 'session' | 'journey' | 'cleanup' }[];
      rules?: { id: string; expected: number; passed: number }[];
      features: { id: string; expected: number; passed: number }[];
      cases: { id: string; expected: number; passed: number }[] }[];
    passed: boolean; summary?: string; at?: string; recordedAt?: string; attempt?: number;
    stageAttempt?: number; infrastructure?: boolean;
    skipped?: { kind: string; rule?: string; reason: string }[];
    webRevision?: { pages: { id: string; changed: boolean; owner: string; file: string }[] };
    evidence?: { id: string; kind?: string; tasks?: TaskReplay[]; passed: boolean; exitCode?: number | null;
      mutation?: { rule: string; fact: string; file: string; journeyId?: string; step?: number; status: 'killed' | 'survived' | 'invalid' | 'unreached' };
      caseIds?: string[];
      features?: { id: string; pageId: string; state: string; caseId: string; entryIds?: string[] }[];
      motion?: { reducedMotion: boolean; activeAnimationCount: number; exercised: boolean;
        findings: { code: string; detail: string; element?: string }[] }[] }[];
    review?: { reviewedCaseIds?: string[]; findings?: { criterionId: string; message: string; id?: string; status?: 'new' | 'open' }[];
      revisionReview?: { id: string; desktop: string; narrow: string; behavior: string; blocker: boolean }[];
      suggestions?: string[]; resolvedIds?: string[]; reused?: boolean } | null;
  } | null;
};
export type Snapshot = {
  runs: RunSummary[]; stages: Stage[]; stageGraph?: StageGraph; defaultModel: Model;
  worker?: WorkerHeartbeat; nextCursor?: string;
};

export type Direction = 'A' | 'B' | 'C';
export type Start = {
  market?: Market;
  action: 'start'; title: string; idea: string; mode: Mode; platforms: Platform[];
  models: Models; repoPath?: string; maxRepairs?: number; requestId?: string; reviewGates?: ('direction' | 'prototype')[];
};
export type Mutation = Start | { action: 'answer'; runId: string; expectedRound: number; answers: Answer[] } |
  { action: 'review_requirements'; runId: string; expectedDigest: string } &
    ({ decision: 'approve'; feedback?: never } | { decision: 'revise'; feedback: string; scopeItem?: string }) |
  { action: 'review_direction'; runId: string; expectedAttempt: number; choice: Direction } |
  { action: 'review_prototype'; runId: string; expectedAttempt: number } &
    ({ decision: 'approve'; feedback?: never } | { decision: 'revise'; feedback: string }) |
  { action: 'models'; runId: string; changes: Models; expectedModels: Models } | { action: 'cancel'; runId: string; expectedStatus?: 'failed' } |
  { action: 'retry'; runId: string } & ({ continueRepair?: never; expectedVerifyAttempt?: number } |
    { continueRepair: true; expectedVerifyAttempt: number });
export type DesignReviewStatus = 'pending' | 'approved' | 'excluded';
export type DesignReviews = {
  revision: number;
  mode: 'prefer' | 'only';
  items: Record<string, { status: DesignReviewStatus; note: string; updatedAt: string; changed?: boolean }>;
};
type ReviewRequest = { action: 'design_reviews' } |
  { action: 'review_design'; expectedRevision: number } &
    ({ id: string; status: DesignReviewStatus; note: string } | { mode: DesignReviews['mode'] });
type ControlRequest = ReviewRequest | Mutation | { action: 'list'; cursor?: string } | { action: 'get'; runId: string } |
  { action: 'artifact'; runId: string; artifactId: string };
type ControlResult<T extends ControlRequest> =
  T extends ReviewRequest ? DesignReviews :
  T extends { action: 'list' } ? Snapshot : T extends { action: 'artifact' } ? ArtifactContent : Run;
export type ControlClient = <T extends ControlRequest>(input: T, signal: AbortSignal) => Promise<ControlResult<T>>;

export class ControlError extends Error {
  constructor(message: string, readonly status = 0, readonly uncertain = false) {
    super(message);
  }
}

export const tokenKey = 'appfoundry.operator-token';

export function getToken() {
  try { return sessionStorage.getItem(tokenKey) ?? ''; } catch { return ''; }
}

function validDesignReviews(data: Record<string, unknown>) {
  return Number.isSafeInteger(data.revision) && (data.mode === 'prefer' || data.mode === 'only')
    && data.items && typeof data.items === 'object' && !Array.isArray(data.items)
    && Object.values(data.items).every(item => item && ['pending', 'approved', 'excluded'].includes(item.status)
      && typeof item.note === 'string' && typeof item.updatedAt === 'string'
      && (item.changed === undefined || typeof item.changed === 'boolean'));
}

export async function liveControl<T extends ControlRequest>(
  input: T,
  signal: AbortSignal,
  token: string,
): Promise<ControlResult<T>> {
  let response: Response;
  let result: { ok?: boolean; error?: unknown; data?: unknown } | undefined;
  try {
    response = await fetch('/api/control', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(input.action === 'design_reviews' || input.action === 'review_design'
        ? { ...input, catalog: import.meta.env.APPFOUNDRY_DESIGN_VERSION } : input),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    result = await response.json().catch(() => undefined);
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ControlError('无法连接控制服务，请检查网络。', 0, true);
  }

  signal.throwIfAborted();
  // Keep browser-authorization data out of visible feedback even if echoed upstream.
  const message = typeof result?.error === 'string' && result.error
    ? (token ? result.error.replaceAll(token, '[已隐藏]') : result.error)
    : undefined;
  if (response.status === 401) throw new ControlError('访问令牌无效或已失效，请重新输入。', 401);
  if (response.status === 403) throw new ControlError(message ?? '没有访问权限。', 403);
  if (!response.ok || result?.ok !== true || !result.data || typeof result.data !== 'object') {
    throw new ControlError(
      message ?? (response.status === 413 ? '内容超过大小上限。' : '控制服务未返回可用结果。'),
      response.status,
      response.ok || response.status >= 500,
    );
  }
  const data = result.data as Record<string, unknown>;
  const valid = input.action === 'design_reviews' || input.action === 'review_design' ? validDesignReviews(data)
    : input.action === 'list' ? Array.isArray(data.runs) && Array.isArray(data.stages) &&
      typeof (data.defaultModel as Partial<Model> | undefined)?.model === 'string'
    : input.action === 'artifact' ? typeof data.content === 'string' && typeof data.mime === 'string' &&
      typeof data.filename === 'string' && (data.encoding === 'utf8' || data.encoding === 'base64')
    : typeof data.id === 'string' && typeof data.title === 'string' &&
      (input.action === 'start' || data.id === input.runId);
  if (!valid) throw new ControlError('控制服务返回的内容与请求不匹配。', response.status, true);
  return result.data as ControlResult<T>;
}
