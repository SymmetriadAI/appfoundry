import { useState } from 'react';
import catalog from '../../../docs/design-guidelines/landing-references/catalog.json';

const viewNames: Record<string, string> = { scroll: '滚动分镜', hero: '首屏载入分镜', desktop: '桌面截图', mobile: '手机长图', thumbnail: '首屏缩略图' };

export function LandingReferences() {
  const params = new URLSearchParams(location.search);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [provider, setProvider] = useState(params.get('source') ?? '');
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const cases = catalog.cases.filter(entry => {
    const text = [entry.name, entry.id, entry.provider, entry.style, entry.question, ...entry.tags].join(' ').toLowerCase();
    return (!provider || provider === entry.provider) && terms.every(term => text.includes(term));
  });
  function update(q: string, source: string) {
    setQuery(q);
    setProvider(source);
    const params = new URLSearchParams({ view: 'landing' });
    if (q) params.set('q', q);
    if (source) params.set('source', source);
    history.replaceState(history.state, '', '?' + params.toString());
  }
  return <>
    <header className="library-intro">
      <a className="guide-back" href="./design-library.html">← 设计目录</a>
      <h1>Landing Page 参考库</h1>
      <p>按产品或设计问题查找案例，打开原站和对应的渲染截图。</p>
      <div className="reference-controls">
        <label>搜索案例<input type="search" value={query} placeholder="开发者、旅行、排版…"
          onChange={event => update(event.target.value, provider)} /></label>
        <label>资料来源<select value={provider} onChange={event => update(query, event.target.value)}>
          <option value="">全部来源</option>
          {Object.entries(catalog.providers).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
        </select></label>
      </div>
    </header>
    <p className="library-result-count" role="status">{cases.length} 个案例</p>
    <ul className="reference-list">{cases.map(entry => <li key={entry.id}>
      <div><h2><a href={entry.url}>{entry.name}</a></h2><p>{entry.tags.join(' · ')}</p></div>
      <div><p>{entry.question}</p><p className="reference-views">
        {Object.entries(entry.images).map(([view, url]) => <a key={view} href={url}>{viewNames[view]}</a>)}
        {'motion' in entry && entry.motion && <a href={entry.motion}>滚动录屏</a>}
        <a href={entry.source}>来源 · {entry.date}</a>
      </p></div>
    </li>)}</ul>
    {!cases.length && <button className="library-secondary" type="button" onClick={() => update('', '')}>清除搜索和筛选</button>}
    <section className="guide-section"><h2>查找更多参考</h2>
      <p className="reference-views">{catalog.directories.map(d => <a key={d.url} href={d.url}>{d.name} · {d.focus}</a>)}</p>
      <a href={catalog.directories[0].source}>目录来源 · design-inspo</a>
    </section>
  </>;
}
