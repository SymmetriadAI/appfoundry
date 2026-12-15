export function hasWebLocalization(run) {
  return run.protocolVersion >= 7 && run.platforms.includes('web');
}

export const webLanguageBehavior = 'Ship Simplified Chinese (zh-CN) and English (en) on every new or changed Web page, including product and landing surfaces. Reuse existing locales and translation infrastructure. On first visit select the first supported browser language, matching regional variants; fall back to zh-CN in new projects and preserve an established project fallback. Provide a keyboard-accessible 中文 / English selector that shows the active language. An explicit choice takes priority on future visits. In the interactive app keep the equivalent page, query, fragment, user input and application state when switching. Update the document language, title, visible interface copy, accessible names, and loading, empty, validation and error states. Format dates and numbers for the active locale. Preserve user-authored content and identifiers. On a public landing page place one visible locale switcher in the global header, navigation or footer. Keep section headings, cards and workflow steps free of repeated language controls. For script-free sites link the global selector to the equivalent localized page and give both versions matching section IDs. In the enhanced UI carry the current query and fragment through that same selector. Use locale-specific URLs that survive reload and sharing, and negotiate supported browser languages at the hosting entry point. Use keyed messages with interpolation and plural rules so another locale can be added independently of components.';

export const webLanguageEvidence = 'Exercise the shipping UI in a real browser. In fresh contexts verify English and Chinese browser preferences (including regional variants) and an unsupported preference with the project fallback. For an affected landing route verify a single global selector at desktop and narrow widths, including after a section jump. On a representative affected route switch in both directions with the keyboard. Assert actual translated content and accessible names, document.documentElement.lang, and that the same view and any entered values survive. Reload and navigate with an explicit choice that differs from the browser preference. Check relevant feedback states and that both languages fit a narrow viewport.';

export function webLanguageCases(run, catalog) {
  if (!hasWebLocalization(run)) return [];
  const changed = new Set(catalog.changedPageIds);
  const surfaces = new Map();
  for (const page of catalog.pages) {
    if (page.platform !== 'web' || (run.mode === 'incremental' && !changed.has(page.id))) continue;
    if (!surfaces.has(page.surface)) surfaces.set(page.surface, new Set());
    for (const id of page.flowIds) surfaces.get(page.surface).add(id);
  }
  return [...surfaces].map(([surface, flows]) => ({
    id: `web-i18n-${surface}`, surface, flowIds: [...flows],
  }));
}
