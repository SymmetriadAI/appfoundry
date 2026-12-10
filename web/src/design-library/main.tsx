import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from '../components/Icon';
import { catalogHref, groups, matches, preview, searchStyles, styles, typographyText, type Category, type Style } from './catalog';
import { LandingReferences } from './LandingReferences';
import { TypographyGuide } from './TypographyGuide';
import '../styles.css';
import './library.css';

function SearchField({ id, label, placeholder, value, onChange }: {
  id: string; label: string; placeholder: string; value: string; onChange: (value: string) => void;
}) {
  return <div className="library-search" role="search" aria-label={label}>
    <label className="sr-only" htmlFor={id}>{label}</label>
    <Icon name="search" />
    <input id={id} type="search" value={value} placeholder={placeholder}
      autoComplete="off" onChange={event => onChange(event.target.value)} />
  </div>;
}

function StyleCard({ style, href, eager }: { style: Style; href: string; eager: boolean }) {
  return <li>
    <a className="style-card" href={href} aria-labelledby={`style-${style.id}`}>
      <img src={preview(style.id)} alt="" width="960" height="480" loading={eager ? 'eager' : 'lazy'} decoding="async" />
      <div className="style-card-text">
        <h3 id={`style-${style.id}`}>{style.zh}</h3>
        <p className="style-english" lang="en">{style.name}</p>
        <p className="style-summary">{style.summary}</p>
        <span className="style-card-arrow" aria-hidden="true">↗</span>
      </div>
    </a>
  </li>;
}

function Catalog({ initialQuery, initialCategory }: { initialQuery: string; initialCategory: Category }) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory);
  const matching = searchStyles(query);
  const visible = category === 'all' ? matching : matching.filter(style => style.category === category);

  function update(nextQuery: string, nextCategory: Category) {
    setQuery(nextQuery);
    setCategory(nextCategory);
    history.replaceState(history.state, '', catalogHref(nextQuery, nextCategory));
  }

  function groupButton(id: Category, title: string, count: number) {
    return <button className="library-filter" type="button" aria-pressed={category === id}
      onClick={() => update(query, id)}>{title}<span>{count}</span></button>;
  }

  return <>
    <section className="library-intro">
      <h1>设计库</h1>
      <a className="guide-back" href="?view=landing">Landing Page 参考库 →</a>
      <p>查找界面风格和动效的设计宗旨、实施指南与网页案例。</p>
      <SearchField id="style-search" label="搜索设计库" placeholder="搜索风格、字体或网页案例"
        value={query} onChange={next => update(next, category)} />
    </section>
    <div className="catalog-layout">
      <aside className="catalog-sidebar">
        <div className="catalog-filters" aria-label="按类别筛选">
          {groupButton('all', '全部样式', matching.length)}
          {(['ui', 'motion'] as const).map(kind => <div key={kind} className="filter-group">
            <h2>{kind === 'ui' ? '界面风格' : '动效'}</h2>
            {groups.filter(group => group.kind === kind).map(group =>
              <div key={group.id}>{groupButton(group.id, group.title, matching.filter(style => style.category === group.id).length)}</div>)}
          </div>)}
        </div>
        <div className="catalog-filter-compact">
          <label htmlFor="style-category">类别</label>
          <select id="style-category" value={category}
            onChange={event => update(query, event.target.value as Category)}>
            <option value="all">全部样式（{matching.length}）</option>
            {(['ui', 'motion'] as const).map(kind => <optgroup label={kind === 'ui' ? '界面风格' : '动效'} key={kind}>
              {groups.filter(group => group.kind === kind).map(group =>
                <option value={group.id} key={group.id}>
                  {group.title}（{matching.filter(style => style.category === group.id).length}）
                </option>)}
            </optgroup>)}
          </select>
        </div>
      </aside>
      <div className="catalog-results">
        <p className="library-result-count" role="status">{visible.length} 个样式</p>
        {visible.length ? groups.map(group => {
          const entries = visible.filter(style => style.category === group.id);
          return entries.length > 0 && <section key={group.id} className="catalog-group" aria-labelledby={`group-${group.id}`}>
            <h2 id={`group-${group.id}`}>{group.title}</h2>
            <ul className="style-grid">
              {entries.map(style => <StyleCard key={style.id} style={style}
                href={catalogHref(query, category, style.id)} eager={visible.indexOf(style) < 3} />)}
            </ul>
          </section>;
        }) : <div className="library-empty">
          <h2>没有匹配的样式</h2>
          <p>试试其他关键词，或查看全部类别。</p>
          <button type="button" className="library-secondary" onClick={() => {
            update('', 'all');
            document.getElementById('style-search')?.focus();
          }}>清除搜索和筛选</button>
        </div>}
      </div>
    </div>
  </>;
}

type GuideSection = { id: string; title: string; text: string; body: ReactNode };

function Detail({ style, back }: { style: Style; back: string }) {
  const [query, setQuery] = useState('');
  const group = groups.find(item => item.id === style.category);
  const sections: GuideSection[] = [
    { id: 'intent', title: '设计宗旨', text: style.intent, body: <p>{style.intent}</p> },
    { id: 'selection', title: '选用场景', text: [...style.fit, ...style.avoid].join(' '),
      body: <div className="guide-selection">
        <div><h3>适合</h3><ul>{style.fit.map(item => <li key={item}>{item}</li>)}</ul></div>
        <div><h3>慎用</h3><ul>{style.avoid.map(item => <li key={item}>{item}</li>)}</ul></div>
      </div> },
    { id: 'guidelines', title: '实施指南', text: style.guidelines.flatMap(item => [item.title, item.text]).join(' '),
      body: <ol className="guide-rules">{style.guidelines.map(rule =>
        <li key={rule.title}><h3>{rule.title}</h3><p>{rule.text}</p></li>)}</ol> },
    { id: 'typography', title: '中英文字体', text: typographyText(style.typography),
      body: <TypographyGuide typography={style.typography} kind={style.kind} /> },
    { id: 'examples', title: '网页案例', text: style.examples.flatMap(item => [item.title, item.url, item.observe, item.scope]).join(' '),
      body: <ul className="guide-refs">{style.examples.map(example => <li key={example.url}>
        <div><a href={example.url}>{example.title}<span aria-hidden="true"> ↗</span></a>
          <span className="example-scope">{example.scope}</span></div>
        <p>{example.observe}</p>
      </li>)}</ul> },
    { id: 'sources', title: '参考资料', text: style.sources.flatMap(item => [item.title, item.url, item.note]).join(' '),
      body: <ul className="guide-refs">{style.sources.map(source => <li key={source.url}>
        <a href={source.url}>{source.title}<span aria-hidden="true"> ↗</span></a>
        <p>{source.note}</p>
      </li>)}</ul> },
  ];
  const nav = sections.filter(section => matches(query, `${section.title} ${section.text}`));
  const searchStatus = nav.length ? `匹配 ${nav.length} 个章节` : '没有匹配的章节';

  useEffect(() => {
    const section = document.getElementById(location.hash.slice(1));
    section?.scrollIntoView();
  }, []);

  return <>
    <header className="guide-header">
      <a className="guide-back" href={back}>← 返回设计目录</a>
      <p className="guide-category">{style.kind === 'ui' ? '界面风格' : '动效'} <span aria-hidden="true">/</span> {group?.title}</p>
      <h1>{style.zh}</h1>
      <p className="guide-english" lang="en">{style.name}</p>
    </header>
    <div className="guide-layout">
      <aside className="guide-sidebar">
        <SearchField id="guide-search" label="在本指南中搜索" placeholder="在本指南中搜索"
          value={query} onChange={setQuery} />
        <p className="guide-search-status" role="status">{query.trim() && searchStatus}</p>
        {nav.length > 0 && <nav aria-label="指南章节"><ul>
          {nav.map(section => <li key={section.id}><a href={`#${section.id}`}>{section.title}</a></li>)}
        </ul></nav>}
      </aside>
      <article className="guide-article">
        <figure className="guide-figure">
          <img src={preview(style.id)} alt={style.visual.motif} width="960" height="480" />
          <figcaption>{style.kind === 'motion' ? '原创动效分镜' : '原创样式示意'}
            {style.visual.frames && <ol className="guide-frames">{style.visual.frames.map(frame =>
              <li key={frame}>{frame}</li>)}</ol>}
          </figcaption>
        </figure>
        {sections.map(section => <section className="guide-section" id={section.id} key={section.id} tabIndex={-1}
          aria-labelledby={`${section.id}-heading`}>
          <h2 id={`${section.id}-heading`}>{section.title}</h2>
          {section.body}
        </section>)}
      </article>
    </div>
  </>;
}

function Library() {
  const params = new URLSearchParams(location.search);
  const initialQuery = params.get('q') ?? '';
  const initialCategory = groups.find(group => group.id === params.get('category'))?.id ?? 'all';
  const isLanding = params.get('view') === 'landing';
  const detailId = params.get('style');
  const style = styles.find(item => item.id === detailId);
  const back = catalogHref(initialQuery, initialCategory);
  useEffect(() => {
    document.title = isLanding ? 'Landing Page 参考库 · AppFoundry' : style ? `${style.zh} · 设计库 · AppFoundry` : '设计库 · AppFoundry';
  }, [style, isLanding]);

  return <>
    <a className="skip-link" href="#library-main">跳到主内容</a>
    <header className="chrome">
      <div className="chrome-inner library-chrome">
        <a className="wordmark" href="/"><span className="brand-mark" aria-hidden="true" />AppFoundry</a>
        <nav aria-label="站内导航">
          <a className="surface-name library-current" href="./design-library.html" aria-current="page">设计库</a>
          <a className="library-console-link" href="/">工作台</a>
        </nav>
      </div>
    </header>
    <main id="library-main" className="library-shell" tabIndex={-1}>
      {isLanding ? <LandingReferences /> : style ? <Detail style={style} back={back} />
        : detailId !== null ? <div className="library-empty"><h1>找不到该样式</h1>
          <p><a href={back}>返回设计目录</a></p></div>
          : <Catalog initialQuery={initialQuery} initialCategory={initialCategory} />}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Library /></StrictMode>);
