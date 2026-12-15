import { t } from '../lib/locale';
import { useId } from 'react';
import { efforts, type Effort, type Model, type Models, type Stage } from '../lib/control';

export type ModelDraft = Record<string, Partial<Model>>;

export function modelOverrides(values: ModelDraft, defaults: Model): Models {
  return Object.fromEntries(Object.entries(values).flatMap(([stage, override]) => {
    const model = override.model?.trim();
    const effort = override.effort;
    return model || effort ? [[stage, { model: model || defaults.model, effort: effort || defaults.effort }]] : [];
  }));
}

export function invalidModel(overrides: Models) {
  return Object.keys(overrides).find(stage => !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(overrides[stage].model));
}

export function ModelFields({ stages, defaults, values, onChange, invalid }: {
  stages: Stage[]; defaults: Model; values: ModelDraft; onChange: (stage: string, value: Partial<Model>) => void; invalid?: string;
}) {
  const prefix = useId();
  return <div className="model-settings">
    <div className="model-row model-head" aria-hidden="true"><span>{t("阶段")}</span><span>{t("模型")}</span><span>{t("推理强度")}</span></div>
    {stages.map(stage => {
      const id = `${prefix}-${stage.id}`;
      const override = values[stage.id] ?? {};
      function change(value: Partial<Model>) {
        onChange(stage.id, { ...override, ...value });
      }
      return <fieldset className="model-row" key={stage.id} aria-labelledby={`${id}-stage`}>
        <span className="model-caption" id={`${id}-stage`}>{t(stage.label)}</span>
        <div className="field model-control">
          <label className="sr-only" htmlFor={`${id}-model`}>{t('{0}的模型', t(stage.label))}</label>
          <input id={`${id}-model`} spellCheck={false} maxLength={120} placeholder={defaults.model}
            aria-invalid={invalid === stage.id || undefined} aria-describedby={invalid === stage.id ? `${id}-error` : undefined}
            value={override.model ?? ''} onChange={event => change({ model: event.target.value })} />
          {invalid === stage.id && <small id={`${id}-error`} className="field-error" role="alert">{t("请输入有效的模型标识。")}</small>}
        </div>
        <div className="field model-control">
          <label className="sr-only" htmlFor={`${id}-effort`}>{t('{0}的推理强度', t(stage.label))}</label>
          <select id={`${id}-effort`} value={override.effort ?? ''} onChange={event => change({ effort: (event.target.value || undefined) as Effort | undefined })}>
            <option value="">{t("默认 · ")}{defaults.effort}</option>
            {efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
          </select>
        </div>
      </fieldset>;
    })}
  </div>;
}
