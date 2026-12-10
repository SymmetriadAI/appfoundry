import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BackLink, Disclosure, Loading } from '../components/Common';
import { Icon } from '../components/Icon';
import { invalidModel, ModelFields, modelOverrides, type ModelDraft } from '../components/ModelFields';
import { Button } from '../components/ui/button';
import type { Mode, Platform, Snapshot, Start } from '../lib/control';

export type NewDraft = {
  mode: Mode; title: string; idea: string; repoPath: string; platforms: Platform[];
  maxRepairs: string; models: ModelDraft; advanced: boolean;
};

export const initialDraft: NewDraft = {
  mode: 'new', title: '', idea: '', repoPath: '', platforms: ['web', 'mobile'],
  maxRepairs: '', models: {}, advanced: false,
};

export function restoreDraft(request?: Start): NewDraft {
  if (!request) return initialDraft;
  return {
    mode: request.mode, title: request.title, idea: request.idea, repoPath: request.repoPath ?? '',
    platforms: request.platforms, maxRepairs: request.maxRepairs?.toString() ?? '', models: request.models,
    advanced: request.maxRepairs !== undefined || Object.keys(request.models).length > 0,
  };
}

const platformLabels: Record<Platform, string> = { web: 'Web', mobile: '移动端' };
const modeChoices = [
  { mode: 'new', title: '新建项目', description: '从产品构想开始', icon: 'folder' },
  { mode: 'incremental', title: '增量迭代', description: '在现有仓库上运行', icon: 'branch' },
] as const;
const platformChoices = [
  { platform: 'web', icon: 'desktop' },
  { platform: 'mobile', icon: 'phone' },
] as const;

type FieldName = 'title' | 'repoPath' | 'platforms' | 'idea' | 'maxRepairs';
type FieldErrors = Partial<Record<FieldName, string>>;

export function NewRun({ snapshot, feedback, hasError, draft, setDraft, onStart, busy, starting, recovering, failure }: {
  snapshot?: Snapshot; feedback: ReactNode; hasError: boolean; draft: NewDraft;
  setDraft: (draft: NewDraft) => void; onStart: (request: Start) => void;
  busy: boolean; starting: boolean; recovering: boolean; failure?: string;
}) {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [modelError, setModelError] = useState<string>();
  const [focusRequest, requestFocus] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const incremental = draft.mode === 'incremental';
  const ideaLabel = incremental ? '本次变更' : '产品构想';

  useLayoutEffect(() => {
    if (focusRequest) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);

  function edit<K extends keyof NewDraft>(field: K, value: NewDraft[K]) {
    setDraft({ ...draft, [field]: value });
    if (field in errors) setErrors({ ...errors, [field]: undefined });
    if (field === 'models') setModelError(undefined);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || busy) return;
    const title = draft.title.trim();
    const repoPath = draft.repoPath.trim();
    const idea = draft.idea.trim();
    const maxRepairs = draft.maxRepairs === '' ? undefined : Number(draft.maxRepairs);
    const next: FieldErrors = {};
    if (!title || title.length > 100 || title.includes('\0')) next.title = '请输入 1–100 个字符的项目名称。';
    if (incremental && (!repoPath || repoPath.length > 2048 || repoPath.includes('\0') ||
      !/^(\/|[a-zA-Z]:[\\/]|\\\\)/.test(repoPath))) next.repoPath = '请输入执行器上的 Git 仓库绝对路径。';
    if (!draft.platforms.length) next.platforms = '请至少选择一个目标平台。';
    if (!idea || idea.length > 12_000 || idea.includes('\0')) next.idea = `请输入 1–12000 个字符的${ideaLabel}。`;
    const numberInput = event.currentTarget.elements.namedItem('maxRepairs') as HTMLInputElement;
    if (numberInput.validity.badInput || (maxRepairs !== undefined &&
      (!Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 8))) {
      next.maxRepairs = '请输入 0–8 的整数。';
    }
    const models = modelOverrides(draft.models, snapshot.defaultModel);
    const invalid = invalidModel(models);
    setErrors(next);
    setModelError(invalid);
    if (invalid || Object.keys(next).length) {
      if (invalid || next.maxRepairs) edit('advanced', true);
      requestFocus(count => count + 1);
      return;
    }
    onStart({ action: 'start', title, idea, mode: draft.mode, platforms: draft.platforms, models,
      ...(incremental && { repoPath }), ...(maxRepairs !== undefined && { maxRepairs }) });
  }

  function error(field: FieldName) {
    return errors[field] && <small id={`new-${field}-error`} className="field-error" role="alert">{errors[field]}</small>;
  }

  return <div className="new-run narrow">
    <BackLink />
    <div className="page-heading"><h1 tabIndex={-1}>新建运行</h1></div>
    {feedback}
    <form className="panel create-panel" ref={form} onSubmit={submit} noValidate aria-busy={starting}>
      <fieldset disabled={starting} aria-label="项目配置">
        <div className="create-fields">
          <fieldset>
            <legend>运行方式</legend>
            <div className="option-set">
              {modeChoices.map(choice => <label className="option-tile" key={choice.mode} aria-label={choice.title}>
                <input type="radio" name="mode" value={choice.mode} checked={draft.mode === choice.mode} onChange={() => edit('mode', choice.mode)} />
                <span className="choice"><span className="choice-title"><Icon name={choice.icon} />{choice.title}</span>
                  <small className="meta">{choice.description}</small></span>
              </label>)}
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="new-title">项目名称</label>
            <input id="new-title" required value={draft.title} maxLength={100} aria-invalid={!!errors.title}
              aria-describedby={errors.title ? 'new-title-error' : undefined} onChange={event => edit('title', event.target.value)} />
            {error('title')}
          </div>
          {incremental && <div className="field">
            <label htmlFor="new-repo">现有仓库路径</label>
            <input id="new-repo" className="mono" spellCheck={false} required value={draft.repoPath} maxLength={2048}
              placeholder="/workspaces/my-app" aria-invalid={!!errors.repoPath}
              aria-describedby={errors.repoPath ? 'repo-hint new-repoPath-error' : 'repo-hint'}
              onChange={event => edit('repoPath', event.target.value)} />
            <small id="repo-hint" className="meta">填写执行器所在机器上的 Git 仓库绝对路径。</small>
            {error('repoPath')}
          </div>}
          <fieldset className="platforms">
            <legend>目标平台</legend>
            <div className="option-set">{platformChoices.map(choice => <label className="option-tile" key={choice.platform} aria-label={platformLabels[choice.platform]}>
              <input type="checkbox" name="platforms" value={choice.platform} checked={draft.platforms.includes(choice.platform)}
                aria-invalid={!!errors.platforms} aria-describedby={errors.platforms ? 'new-platforms-error' : undefined}
                onChange={event => edit('platforms', event.target.checked
                  ? platformChoices.map(item => item.platform).filter(platform => platform === choice.platform || draft.platforms.includes(platform))
                  : draft.platforms.filter(platform => platform !== choice.platform))} />
              <span className="choice-title"><Icon name={choice.icon} />{platformLabels[choice.platform]}</span>
            </label>)}</div>
            {error('platforms')}
          </fieldset>
          <div className="field">
            <label htmlFor="new-idea">{ideaLabel}</label>
            <textarea id="new-idea" required value={draft.idea} maxLength={12000} aria-invalid={!!errors.idea}
              aria-describedby={errors.idea ? 'idea-hint new-idea-error' : 'idea-hint'}
              onChange={event => edit('idea', event.target.value)} />
            <small id="idea-hint" className="meta">遇到需要你决策的问题时，运行会暂停并等待回答。</small>
            {error('idea')}
          </div>
        </div>
        <Disclosure title="高级设置" icon="sliders" className="advanced" open={draft.advanced}
          onToggle={open => { if (open !== draft.advanced) edit('advanced', open); }}
          extra={snapshot && <code className="default-model"><span>默认 </span>{snapshot.defaultModel.model} · {snapshot.defaultModel.effort}</code>}>
          {snapshot && <ModelFields stages={snapshot.stages} defaults={snapshot.defaultModel} values={draft.models}
            onChange={(stage, value) => edit('models', { ...draft.models, [stage]: value })} invalid={modelError} />}
          {!snapshot && !hasError && <Loading>正在读取阶段模型</Loading>}
          <div className="field repair-limit">
            <label htmlFor="repair-limit">最多自动修复轮数</label>
            <input id="repair-limit" name="maxRepairs" type="number" min="0" max="8" step="1" placeholder="使用默认值"
              value={draft.maxRepairs} aria-invalid={!!errors.maxRepairs}
              aria-describedby={errors.maxRepairs ? 'new-maxRepairs-error' : undefined}
              onChange={event => edit('maxRepairs', event.target.value)} />
            {error('maxRepairs')}
          </div>
        </Disclosure>
      </fieldset>
      <p role="alert" className={failure ? 'submit-error' : 'sr-only'}>{failure}</p>
      <div className="create-actions"><Button type="submit" disabled={!snapshot || busy}>{starting ? '正在启动' : recovering ? '恢复上次提交' : '启动流水线'}<Icon name="arrow" /></Button></div>
    </form>
  </div>;
}
