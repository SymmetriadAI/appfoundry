// Browser-facing types for .appfoundry/openapi.json. Older records may omit
// evidence and execution metadata added after their original publication.
export const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof efforts[number];
export type Model = { model: string; effort: Effort };
export type Models = Record<string, Model>;
export type Mode = 'new' | 'incremental';
export type Platform = 'web' | 'mobile';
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
export type Artifact = { id: string; stage: string; path: string; label?: string; kind?: string; createdAt?: string };
export type ArtifactContent = { mime: string; filename: string; encoding: 'utf8' | 'base64'; content: string };
export type WorkerHeartbeat = { online: boolean; lastSeen: string | null };
export type RunSummary = {
  assignedWorker?: WorkerHeartbeat;
  id: string; title: string; mode: Mode; platforms: Platform[]; status: RunStatus;
  createdAt: string; updatedAt: string; currentStage: string | null; repoPath?: string | null;
};
export type Run = RunSummary & {
  idea?: string; workspace?: string | null; baseCommit?: string | null;
  checkpoint?: string | null; deliveryCommit?: string | null; finalizingDelivery?: boolean; models?: Models;
  stages?: Record<string, StageState>; questions?: Question[]; answers?: Answer[];
  conversation?: { questions: Question[]; answers: Answer[] }[]; events?: RunEvent[]; artifacts?: Artifact[];
  error?: string | null; repairCount?: number; maxRepairs?: number;
  verification?: {
    passed: boolean; summary?: string; at?: string; recordedAt?: string; attempt?: number;
    stageAttempt?: number; infrastructure?: boolean;
    evidence?: { id: string; passed: boolean; exitCode?: number | null }[];
    review?: { findings?: { criterionId: string; message: string }[] } | null;
  } | null;
};
export type Snapshot = {
  runs: RunSummary[]; stages: Stage[]; stageGraph?: StageGraph; defaultModel: Model;
  worker?: WorkerHeartbeat;
};

export type Start = {
  action: 'start'; title: string; idea: string; mode: Mode; platforms: Platform[];
  models: Models; repoPath?: string; maxRepairs?: number; requestId?: string;
};
export type Mutation = Start | { action: 'answer'; runId: string; expectedRound: number; answers: Answer[] } |
  { action: 'models'; runId: string; changes: Models; expectedModels: Models } | { action: 'cancel'; runId: string; expectedStatus?: 'failed' } |
  { action: 'retry'; runId: string } & ({ continueRepair?: never; expectedVerifyAttempt?: number } |
    { continueRepair: true; expectedVerifyAttempt: number });
export type ReferenceStory = {
  coverage:'full'|'partial'; thesis:string;
  sections:{title:string; role:string; position:string; question:string; evidence:string; transition:string}[];
  handoffs:{action:string; destination:string; evidence:string; purpose:string}[];
};
export type ReferenceEntry = {id:string; name:string; url:string; source:string; date:string; style:string; tags:string[]; question:string;
  images:Partial<Record<string,string>>; motion?:string; revision?:string; design?:Record<string,string|string[]>; story?:ReferenceStory};
type ReferenceRequest = {action:'search_references';query:string;provider:string;story?:boolean} | {action:'reference_image';id:string;view:string;revision:string};
type ControlRequest = ReferenceRequest | Mutation | { action: 'list' } | { action: 'get'; runId: string } |
  { action: 'artifact'; runId: string; artifactId: string };
type ControlResult<T extends ControlRequest> =
  T extends { action: 'search_references' } ? {indexed:boolean; rows:ReferenceEntry[]; total:number} :
  T extends { action: 'reference_image' } ? {content:string; mime:string} :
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
      body: JSON.stringify(input),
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
  if (response.status === 403) throw new ControlError('没有访问权限。', 403);
  if (!response.ok || result?.ok !== true || !result.data || typeof result.data !== 'object') {
    throw new ControlError(
      message ?? (response.status === 413 ? '内容超过大小上限。' : '控制服务未返回可用结果。'),
      response.status,
      response.ok || response.status >= 500,
    );
  }
  const data = result.data as Record<string, unknown>;
  const valid = input.action === 'search_references' ? Array.isArray(data.rows) && typeof data.indexed === 'boolean' :
    input.action === 'reference_image' ? typeof data.content === 'string' && ['image/jpeg','image/webp'].includes(String(data.mime)) :
    input.action === 'list' ? Array.isArray(data.runs) && Array.isArray(data.stages) &&
      typeof (data.defaultModel as Partial<Model> | undefined)?.model === 'string'
    : input.action === 'artifact' ? typeof data.content === 'string' && typeof data.mime === 'string' &&
      typeof data.filename === 'string' && (data.encoding === 'utf8' || data.encoding === 'base64')
    : typeof data.id === 'string' && typeof data.title === 'string' &&
      (input.action === 'start' || data.id === input.runId);
  if (!valid) throw new ControlError('控制服务返回的内容与请求不匹配。', response.status, true);
  return result.data as ControlResult<T>;
}
