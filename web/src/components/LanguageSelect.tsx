import { selectLocale, t, useLocale } from '../lib/locale';

export function LanguageSelect() {
  const locale = useLocale();
  return <div className="language-select" role="group" aria-label={t('语言')}>
    <button type="button" lang="zh-CN" aria-pressed={locale === 'zh-CN'} onClick={() => selectLocale('zh-CN')}>中文</button>
    <button type="button" lang="en" aria-pressed={locale === 'en'} onClick={() => selectLocale('en')}>English</button>
  </div>;
}
