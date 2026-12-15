import { t } from '../lib/locale';
import { fontRows, typefaces, type Style, type Typography } from './catalog';

function FontChoice({ family, weight }: { family: string; weight: string }) {
  const { url, zhName } = typefaces[family];
  return <>
    <a href={url} lang={zhName ? 'zh-CN' : 'en'}>{zhName ?? family}</a>
    {zhName && <span lang="en" className="font-family-name">{family}</span>}
    <span className="font-weight">{t("字重 ")}{weight}</span>
  </>;
}

function FontTable({ title, rows }: { title: string; rows: ReturnType<typeof fontRows> }) {
  return <table className="font-table">
    <caption>{title}</caption>
    <thead>
      <tr><th scope="col">{t("用途")}</th><th scope="col">{t("中文（简体）")}</th><th scope="col" lang="en">English</th></tr>
    </thead>
    <tbody>
      {rows.map(({ label, zh, en, weight, zhWeight }) => <tr key={label}>
        <th scope="row">{t(label)}</th>
        <td><FontChoice family={zh} weight={zhWeight ?? weight} /></td>
        <td><FontChoice family={en} weight={weight} /></td>
      </tr>)}
    </tbody>
  </table>;
}

export function TypographyGuide({ typography, kind }: { typography: Typography; kind: Style['kind'] }) {
  const product = fontRows(typography, 'product');
  const landing = fontRows(typography, 'landing');
  const families = new Set([...product, ...landing].flatMap(({ zh, en }) => [zh, en]));
  return <>
    <FontTable title={kind === 'motion' ? t('动效示例') : t('产品界面')} rows={product} />
    {landing.length > 0 && <FontTable title="Landing Page" rows={landing} />}
    <ul className="font-rules">
      {typography.rules.map(rule => <li key={rule}>{rule}</li>)}
    </ul>
    <details className="font-resources">
      <summary>{t("字体回退与授权")}</summary>
      <dl>
        {[...families].map(family => {
          const { fallbacks, zhName, licenseUrl, licenseNote, weights, syntheticWeight } = typefaces[family];
          return <div key={family}>
            <dt lang={zhName ? 'zh-CN' : 'en'}>{zhName ?? family}</dt>
            <dd><code lang="en">{fallbacks.join(', ')}</code></dd>
            <dd>{t("可用字重")} · {weights.join(', ')}</dd>
            {syntheticWeight === false && <dd>{t("仅使用实际字重，关闭字体伪粗体。")}</dd>}
            {licenseUrl && <dd><a href={licenseUrl}>{t("授权")}</a>{licenseNote && ` · ${licenseNote}`}</dd>}
          </div>;
        })}
      </dl>
    </details>
  </>;
}
