import { Button } from '../components/ui/button';
import { MotionRecipes, motionRecipeSearchText } from './MotionRecipes';
import { MotionDemo } from './MotionDemo';
import { LanguageSelect } from '../components/LanguageSelect';
import { t, useLocale, currentLocale } from '../lib/locale';
import { StrictMode, useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Icon } from '../components/Icon';
import { catalogHref, dimensionName, dimensionText, englishSummary, groups, matches, preview, searchStyles, styles, typographyText, type Category, type Style } from './catalog';
import { casesHref, matchingCases, taskSurface, TaskCases, tasks } from './TaskCases';
import { Review } from './Review';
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

function StyleCard({ style, href, eager, onNavigate }: {
  style: Style; href: string; eager: boolean; onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string, direction: 'forward' | 'back') => void;
}) {
  return <li className={style.kind === 'motion' ? 'motion-card' : undefined}>
    {style.kind === 'motion' && <MotionDemo id={style.id} />}
    <a className="style-card" href={href} aria-labelledby={`style-${style.id}`} onClick={event => onNavigate(event, href, 'forward')}>
      {style.kind === 'ui' && <img src={preview(style.id)} alt="" width="960" height="480" loading={eager ? 'eager' : 'lazy'} decoding="async" />}
      <div className="style-card-text">
        <h3 id={`style-${style.id}`}>{currentLocale() === 'en' ? style.name : style.zh}</h3>
        <p className="style-english" lang={currentLocale() === 'en' ? 'zh-CN' : 'en'}>{currentLocale() === 'en' ? style.zh : style.name}</p>
        <p className="style-summary">{currentLocale() === 'en' ? englishSummary(style) : style.summary}</p>
        <span className="style-card-arrow" aria-hidden="true">↗</span>
      </div>
    </a>
  </li>;
}

const libraries = [
  { key: 'product', label: '网页设计', href: casesHref('', 'product') },
  { key: 'landing', label: '落地页', href: casesHref('', 'landing') },
  { key: 'ui', label: '视觉风格', href: catalogHref('', 'all', undefined, 'ui') },
  { key: 'motion', label: '动效', href: catalogHref('', 'all', undefined, 'motion') },
] as const;

function selectedLibrary(params: URLSearchParams) {
  const view = params.get('view');
  if (view === 'review' || view === 'ui' || view === 'motion' || view === 'styles') return view;
  if (view === 'cases') return taskSurface(params);
  if (params.has('style') || params.has('category') || params.has('q')) return 'styles';
  return 'product';
}

function Catalog({ params, category, onSearch, onNavigate }: {
  params: URLSearchParams; category: Category; onSearch: (search: string) => void;
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string, direction: 'forward' | 'back') => void;
}) {
  const query = params.get('q') ?? '';
  const view = selectedLibrary(params);
  const cases = view === 'product' || view === 'landing' || view === 'all';
  const review = view === 'review';
  const styleView = view === 'ui' || view === 'motion' ? view : 'styles';
  const kinds = (['ui', 'motion'] as const).filter(kind => styleView === 'styles' || kind === styleView);
  const matching = cases || review ? [] : searchStyles(query).filter(style => kinds.includes(style.kind));
  const scope = libraries.find(library => library.key === view);
  const combinedHref = cases ? casesHref(query) : catalogHref(query);
  const reviewParams = new URLSearchParams({ view: 'review' });
  if (scope) reviewParams.set('kind', scope.key);
  if (query.trim()) reviewParams.set('q', query);
  const visible = category === 'all' ? matching : matching.filter(style => style.category === category);

  function replace(href: string) {
    history.replaceState(history.state, '', href);
    onSearch(location.search);
  }

  function update(nextQuery: string, nextCategory: Category) {
    replace(cases ? casesHref(nextQuery, taskSurface(params)) : catalogHref(nextQuery, nextCategory, undefined, styleView));
  }

  function groupButton(id: Category, title: string, count: number) {
    return <button className="library-filter" type="button" aria-pressed={category === id}
      onClick={() => update(query, id)}>{title}<span>{count}</span></button>;
  }

  return <>
    <section className="library-intro">
      <div className="library-heading">
        <h1>{t('设计库')}</h1>
        <Button asChild variant={review ? 'outline' : 'default'}>
          <a href="./design-library.html?view=review" aria-current={review ? 'page' : undefined}
            onClick={event => onNavigate(event, './design-library.html?view=review', 'forward')}>
            <Icon name="check-circle" />{t('人工筛选')}
          </a>
        </Button>
      </div>
      <div className="library-toolbar">
        <nav className="library-views" aria-label={t('设计库视图')}>
          {libraries.map(({ key, label, href }) => <a key={key} href={href} aria-current={view === key ? 'page' : undefined}
            onClick={event => onNavigate(event, href, 'forward')}>{t(label)}
            <small aria-hidden="true">{key === 'product' || key === 'landing'
              ? tasks.filter(item => item.surface === key).length : styles.filter(item => item.kind === key).length}</small>
          </a>)}
        </nav>
        {!review && <SearchField id="style-search" label={t("搜索设计库")} placeholder={cases ? t('搜索品牌或任务，如审批、预订') : t('搜索风格、设计维度、字体或网页案例')}
          value={query} onChange={next => update(next, category)} />}
      </div>
    </section>
    {!review && <div className="library-scope">
      <div>
        <span role="status">{cases ? t('共 {0} 个案例', matchingCases(query, view).length) : <>{visible.length}{t(' 个样式')}</>}</span>
        {scope ? <a href={combinedHref}
          onClick={event => onNavigate(event, combinedHref, 'forward')}>
          {cases ? t('全部任务案例') : t('全部风格与动效')}
        </a> : <strong>{cases ? t('全部任务案例') : t('全部风格与动效')}</strong>}
      </div>
      {scope && <a href={'./design-library.html?' + reviewParams.toString()}>
        {t('筛选本库')} <Icon name="arrow" />
      </a>}
    </div>}
    {review ? <Review params={params} onUpdate={replace} /> : cases ? <TaskCases params={params} onUpdate={replace} /> : <div className="catalog-layout">
      <aside className="catalog-sidebar">
        <div className="catalog-filters" role="group" aria-label={t("按类别筛选")}>
          {groupButton('all', t('全部样式'), matching.length)}
          {kinds.map(kind => <div key={kind} className="filter-group">
            <h2>{kind === 'ui' ? t('界面风格') : t('动效')}</h2>
            {groups.filter(group => group.kind === kind).map(group =>
              <div key={group.id}>{groupButton(group.id, t(group.title), matching.filter(style => style.category === group.id).length)}</div>)}
          </div>)}
        </div>
        <div className="catalog-filter-compact">
          <label htmlFor="style-category">{t("类别")}</label>
          <select id="style-category" value={category}
            onChange={event => update(query, event.target.value as Category)}>
            <option value="all">{t("全部样式（")}{matching.length}{currentLocale() === 'en' ? ')' : '）'}</option>
            {kinds.map(kind => <optgroup label={kind === 'ui' ? t('界面风格') : t('动效')} key={kind}>
              {groups.filter(group => group.kind === kind).map(group =>
                <option value={group.id} key={group.id}>
                  {t(group.title)}{currentLocale() === 'en' ? ' (' : '（'}{matching.filter(style => style.category === group.id).length}{currentLocale() === 'en' ? ')' : '）'}
                </option>)}
            </optgroup>)}
          </select>
        </div>
      </aside>
      <div className="catalog-results">
        {visible.length ? groups.map(group => {
          const entries = visible.filter(style => style.category === group.id);
          return entries.length > 0 && <section key={group.id} className="catalog-group" aria-labelledby={`group-${group.id}`}>
            <h2 id={`group-${group.id}`}>{t(group.title)}</h2>
            <ul className="style-grid">
              {entries.map(style => <StyleCard key={style.id} style={style}
                href={catalogHref(query, category, style.id, styleView)} eager={visible.indexOf(style) < 3} onNavigate={onNavigate} />)}
            </ul>
          </section>;
        }) : <div className="library-empty">
          <h2>{t("没有匹配的样式")}</h2>
          <p>{t("试试其他关键词，或查看全部类别。")}</p>
          <button type="button" className="library-secondary" onClick={() => {
            update('', 'all');
            document.getElementById('style-search')?.focus();
          }}>{t("清除搜索和筛选")}</button>
        </div>}
      </div>
    </div>}
  </>;
}

type GuideSection = { id: string; title: string; text: string; body: ReactNode };

function Detail({ style, back, onNavigate }: {
  style: Style; back: string;
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string, direction: 'forward' | 'back') => void;
}) {
  const [query, setQuery] = useState('');
  const group = groups.find(item => item.id === style.category);
  const sections: GuideSection[] = [
    { id: 'intent', title: t('设计宗旨'), text: [style.intent, t('设计维度'), dimensionText(style)].join(' '),
      body: <>
        <p>{style.intent}</p>
        <p className="guide-dimensions" lang={currentLocale()}>{t('设计维度')}
          {style.dimensions.map(id => {
            const label = dimensionName(id, currentLocale());
            const href = catalogHref(label);
            return <a key={id} href={href} onClick={event => onNavigate(event, href, 'back')}>{label}</a>;
          })}
        </p>
      </> },
    { id: 'selection', title: t('选用场景'), text: [...style.fit, ...style.avoid].join(' '),
      body: <div className="guide-selection">
        <div><h3>{t("适合")}</h3><ul>{style.fit.map(item => <li key={item}>{item}</li>)}</ul></div>
        <div><h3>{t("慎用")}</h3><ul>{style.avoid.map(item => <li key={item}>{item}</li>)}</ul></div>
      </div> },
    ...(style.grammar && style.recommendedMotion ? [{
      id: 'design-parameters', title: t('设计参数'), text: [t('动效搭配'), ...Object.values(style.grammar), ...Object.values(style.recommendedMotion).flat()].join(' '),
      body: <div lang={currentLocale() === 'en' ? 'en' : 'zh-CN'}>
        <dl className="style-grammar">
          <div><dt>{t('圆角')}</dt><dd>{style.grammar.radiusScale.join(' / ')} px</dd></div>
          <div><dt>{t('边界')}</dt><dd>{style.grammar.borderTreatment}</dd></div>
          <div><dt>{t('阴影')}</dt><dd>{style.grammar.shadowStrategy}</dd></div>
          <div><dt>{t('字号比例')}</dt><dd>{style.grammar.typeScaleRatio}</dd></div>
          <div><dt>{t('密度')}</dt><dd>{style.grammar.density}</dd></div>
        </dl>
        <div className="motion-pairings">
          <h3>{t('动效搭配')}</h3>
          {Object.entries(style.recommendedMotion).map(([surface, ids]) =>
            <div key={surface}>{surface === 'product' ? t('产品界面') : 'Landing Page'}
              {ids.map(id => {
                const item = styles.find(candidate => candidate.id === id)!;
                const target = catalogHref('', 'all', id);
                return <a key={id} href={target} onClick={event => onNavigate(event, target, 'forward')}>{currentLocale() === 'en' ? item.name : item.zh}</a>;
              })}
            </div>)}
        </div>
      </div>,
    }] : []),
    { id: 'guidelines', title: t('实施指南'), text: style.guidelines.flatMap(item => [item.title, item.text]).join(' '),
      body: <ol className="guide-rules">{style.guidelines.map(rule =>
        <li key={rule.title}><h3>{rule.title}</h3><p>{rule.text}</p></li>)}</ol> },
    { id: 'typography', title: t('中英文字体'), text: typographyText(style.typography),
      body: <TypographyGuide typography={style.typography} kind={style.kind} /> },
    ...(style.kind === 'motion' ? [{ id: 'motion-recipes', title: t('动效配方'), text: motionRecipeSearchText(),
      body: <MotionRecipes /> }] : []),
    { id: 'examples', title: t('网页案例'), text: style.examples.flatMap(item => [item.title, item.url, item.observe, item.scope]).join(' '),
      body: <ul className="guide-refs">{style.examples.map(example => <li key={example.url}>
        <div><a href={example.url}>{example.title}<span aria-hidden="true"> ↗</span></a>
          <span className="example-scope">{example.scope}</span></div>
        <p>{example.observe}</p>
      </li>)}</ul> },
    { id: 'sources', title: t('参考资料'), text: style.sources.flatMap(item => [item.title, item.url, item.note]).join(' '),
      body: <ul className="guide-refs">{style.sources.map(source => <li key={source.url}>
        <a href={source.url}>{source.title}<span aria-hidden="true"> ↗</span></a>
        <p>{source.note}</p>
      </li>)}</ul> },
  ];
  const nav = sections.filter(section => matches(query, `${section.title} ${section.text}`));
  const searchStatus = nav.length ? t("匹配 {0} 个章节", nav.length) : t('没有匹配的章节');

  useEffect(() => {
    const section = document.getElementById(location.hash.slice(1));
    section?.scrollIntoView();
  }, []);

  return <>
    <header className="guide-header">
      <a className="guide-back" href={back} onClick={event => onNavigate(event, back, 'back')}>{t("← 返回设计目录")}</a>
      <p className="guide-category">{style.kind === 'ui' ? t('界面风格') : t('动效')} <span aria-hidden="true">/</span> {group && t(group.title)}</p>
      <h1>{currentLocale() === 'en' ? style.name : style.zh}</h1>
      <p className="guide-english" lang={currentLocale() === 'en' ? 'zh-CN' : 'en'}>{currentLocale() === 'en' ? style.zh : style.name}</p>
      {currentLocale() === 'en' && <p>{englishSummary(style)}</p>}
    </header>
    <div className="guide-layout">
      <aside className="guide-sidebar">
        <SearchField id="guide-search" label={t("在本指南中搜索")} placeholder={t("在本指南中搜索")}
          value={query} onChange={setQuery} />
        <p className="guide-search-status" role="status">{query.trim() && searchStatus}</p>
        {nav.length > 0 && <nav aria-label={t("指南章节")}><ul>
          {nav.map(section => <li key={section.id}><a href={`#${section.id}`}>{section.title}</a></li>)}
        </ul></nav>}
      </aside>
      <article className="guide-article">
        <figure className="guide-figure">
          <img src={preview(style.id)} alt={currentLocale() === 'en' ? englishSummary(style) : style.visual.motif} width="960" height="480" />
          <figcaption>{style.kind === 'motion' ? t('原创动效分镜') : t('原创样式示意')}
            {style.visual.frames && <ol className="guide-frames">{style.visual.frames.map(frame =>
              <li key={frame}>{frame}</li>)}</ol>}
          </figcaption>
        </figure>
        {style.kind === 'motion' && <MotionDemo key={style.id} id={style.id} />}
        <p className="review-question">{currentLocale() === 'en' ? style.reviewCheck.en : style.reviewCheck.zh}</p>
        <a className="guide-back" href={'./design-library.html?view=review&item=' + style.id + '&kind=' + style.kind}>{t('筛选此素材')}</a>
        {sections.map(section => <section className="guide-section" id={section.id} key={section.id} tabIndex={-1}
          aria-labelledby={`${section.id}-heading`}>
          <h2 id={`${section.id}-heading`}>{section.title}</h2>
          <div lang={['typography', 'motion-recipes', 'design-parameters'].includes(section.id) ? undefined : 'zh-CN'}>{section.body}</div>
        </section>)}
      </article>
    </div>
  </>;
}

function Library() {
  const locale = useLocale();
  const [search, setSearch] = useState(() => location.search);
  const transitionRef = useRef<ViewTransition | null>(null);
  const visitRef = useRef(0);

  const commitSearch = useCallback((nextSearch: string, direction: 'forward' | 'back') => {
    const visit = ++visitRef.current;
    transitionRef.current?.skipTransition();
    const apply = () => {
      setSearch(nextSearch);
      window.scrollTo(0, 0);
    };
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      delete document.documentElement.dataset.navigation;
      apply();
      return;
    }
    document.documentElement.dataset.navigation = direction;
    const transition = document.startViewTransition(() => {
      if (visitRef.current === visit) flushSync(apply);
    });
    transitionRef.current = transition;
    void transition.ready.catch(() => {});
    void transition.finished.finally(() => {
      if (transitionRef.current === transition) {
        transitionRef.current = null;
        if (visitRef.current === visit) delete document.documentElement.dataset.navigation;
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const onPopState = () => commitSearch(location.search, 'back');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [commitSearch]);

  const navigate = useCallback((event: MouseEvent<HTMLAnchorElement>, href: string, direction: 'forward' | 'back') => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url = new URL(href, location.href);
    history.pushState(null, '', url.pathname + url.search + url.hash);
    commitSearch(url.search, direction);
  }, [commitSearch]);

  const params = new URLSearchParams(search);
  const initialQuery = params.get('q') ?? '';
  const view = selectedLibrary(params);
  const initialCategory = groups.find(group => group.id === params.get('category') &&
    (view === 'styles' || group.kind === view))?.id ?? 'all';
  const detailId = params.get('style');
  const style = styles.find(item => item.id === detailId);
  const back = catalogHref(initialQuery, initialCategory, undefined, view === 'ui' || view === 'motion' ? view : 'styles');
  useEffect(() => {
    const title = style ? (locale === 'en' ? style.name : style.zh) : view === 'review' ? t('人工筛选') :
      view === 'all' ? t('全部任务案例') : view === 'styles' ? t('全部风格与动效') :
      t(libraries.find(item => item.key === view)!.label);
    document.title = t("{0} · 设计库 · AppFoundry", title);
  }, [style, locale, view]);

  return <>
    <a className="skip-link" href="#library-main">{t("跳到主内容")}</a>
    <header className="chrome">
      <div className="chrome-inner library-chrome">
        <a className="wordmark" href="/"><span className="brand-mark" aria-hidden="true" />AppFoundry</a>
        <nav aria-label={t("站内导航")}>
          <a className="surface-name library-current" href="./design-library.html" aria-current="page"
            onClick={event => navigate(event, './design-library.html', 'back')}>{t("设计库")}</a>
          <a className="library-console-link" href="/">{t("工作台")}</a>
        </nav>
        <LanguageSelect />
      </div>
    </header>
    <main id="library-main" className="library-shell" tabIndex={-1}>
      {style ? <Detail key={style.id} style={style} back={back} onNavigate={navigate} />
        : detailId !== null ? <div className="library-empty"><h1>{t("找不到该样式")}</h1>
          <p><a href={back} onClick={event => navigate(event, back, 'back')}>{t("返回设计目录")}</a></p></div>
          : <Catalog onSearch={setSearch} params={params} category={initialCategory} onNavigate={navigate} />}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Library /></StrictMode>);
