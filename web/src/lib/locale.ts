import { useSyncExternalStore } from 'react';
import english from './en.json';

export type Locale = 'zh-CN' | 'en';
const key = 'appfoundry.locale';
const translations: Record<string, string> = english;
const listeners = new Set<() => void>();

function preferred(): Locale {
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'zh-CN' || saved === 'en') return saved;
  } catch { /* Language switching also works without storage. */ }
  for (const tag of navigator.languages ?? [navigator.language]) {
    const language = tag.toLowerCase().split('-')[0];
    if (language === 'en') return 'en';
    if (language === 'zh') return 'zh-CN';
  }
  return 'zh-CN';
}

let current = preferred();
document.documentElement.lang = current;
export const currentLocale = () => current;
function update(locale: Locale) {
  if (current === locale) return;
  current = locale;
  document.documentElement.lang = locale;
  listeners.forEach(notify => notify());
}
export function selectLocale(locale: Locale) {
  try { localStorage.setItem(key, locale); } catch { /* Retain the choice for this session. */ }
  update(locale);
}
window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) update(preferred());
});
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
export const useLocale = () => useSyncExternalStore(subscribe, currentLocale);

export function t(source: string, ...values: (string | number)[]): string {
  if (current === 'en') {
    const changedModel = /^阶段模型设置已有更新（([a-z-]+)）。$/.exec(source);
    if (changedModel) return t('阶段模型设置已有更新（{0}）。', changedModel[1]);
  }
  const text = current === 'en' && Object.hasOwn(translations, source) ? translations[source] : source;
  return values.length ? text.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)])) : text;
}
