import { useEffect, useRef, useState } from 'react';
import catalog from '../../../docs/design-guidelines/landing-references/catalog.json';

import { getToken, liveControl, type ReferenceEntry } from '../lib/control';

const viewNames: Record<string, string> = {
  scroll: '滚动分镜',
  hero: '首屏载入分镜',
  desktop: '桌面截图',
  mobile: '手机长图',
  thumbnail: '首屏缩略图',
};

export function LandingReferences() {
  const params = new URLSearchParams(location.search);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [provider, setProvider] = useState(params.get('source') ?? '');
  const [story, setStory] = useState(params.get('story') === '1');
  const [archive, setArchive] = useState<{
    query: string;
    provider: string;
    story: boolean;
    total: number;
    rows: ReferenceEntry[];
  } | null>(null);
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [error, setError] = useState('');
  const imageRequest = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      liveControl({ action: 'search_references', query, provider, story }, abort.signal, getToken())
        .then((result) => {
          if (!abort.signal.aborted) setArchive(result.indexed ? { query, provider, story, ...result } : null);
        })
        .catch(() => {
          if (!abort.signal.aborted) setArchive(null);
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, provider, story]);
  useEffect(
    () => () => {
      imageRequest.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!preview) return;
    dialog.current?.showModal();
    return () => URL.revokeObjectURL(preview.url);
  }, [preview]);
  async function viewImage(entry: ReferenceEntry, view: string) {
    if (!entry.revision) return;
    imageRequest.current?.abort();
    const abort = new AbortController();
    imageRequest.current = abort;
    setError('');
    try {
      const result = await liveControl(
        { action: 'reference_image', id: entry.id, view, revision: entry.revision },
        abort.signal,
        getToken(),
      );
      const bytes = Uint8Array.from(atob(result.content), (c) => c.charCodeAt(0));
      setPreview({
        url: URL.createObjectURL(new Blob([bytes], { type: result.mime })),
        title: entry.name + ' · ' + viewNames[view],
      });
    } catch {
      if (!abort.signal.aborted) setError('这张本地截图暂时无法打开。');
    }
  }
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const current = archive?.query === query && archive.provider === provider && archive.story === story ? archive : null;
  const cases: ReferenceEntry[] =
    current?.rows ??
    (story ? [] : catalog.cases.filter((entry) => {
      const text = [entry.name, entry.id, entry.provider, entry.style, entry.question, ...entry.tags]
        .join(' ')
        .toLowerCase();
      return (!provider || provider === entry.provider) && terms.every((term) => text.includes(term));
    }));
  function update(q: string, source: string, onlyStories = story) {
    setQuery(q);
    setProvider(source);
    setStory(onlyStories);
    const params = new URLSearchParams({ view: 'landing' });
    if (q) params.set('q', q);
    if (source) params.set('source', source);
    if (onlyStories) params.set('story', '1');
    history.replaceState(history.state, '', '?' + params.toString());
  }
  return (
    <>
      <header className="library-intro">
        <a className="guide-back" href="./design-library.html">
          ← 设计目录
        </a>
        <h1>Landing Page 参考库</h1>
        <p>按产品或设计问题查找案例，打开原站和对应的渲染截图。</p>
        <div className="reference-controls">
          <label>
            搜索案例
            <input
              type="search"
              value={query}
              placeholder="开发者、旅行、排版…"
              onChange={(event) => update(event.target.value, provider)}
            />
          </label>
          <label>
            资料来源
            <select value={provider} onChange={(event) => update(query, event.target.value)}>
              <option value="">全部来源</option>
              {Object.entries(catalog.providers).map(([id, p]) => (
                <option key={id} value={id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="reference-story-filter">
            <input type="checkbox" checked={story} onChange={event => update(query, provider, event.target.checked)} />
            有区块叙事分析
          </label>
        </div>
      </header>
      <p className="library-result-count" role="status">
        {current
          ? '本地索引 · ' + current.total + ' 个网站，显示 ' + cases.length + ' 个结果'
          : cases.length + ' 个案例'}
      </p>
      <ul className="reference-list">
        {cases.map((entry) => (
          <li key={entry.id}>
            <div>
              <h2>
                <a href={entry.url}>{entry.name}</a>
              </h2>
              <p>{entry.tags.join(' · ')}</p>
            </div>
            <div>
              <p>{entry.question || entry.design?.purpose}</p>
              <p className="reference-views">
                {Object.entries(entry.images).map(([view, url]) => (
                  <a
                    key={view}
                    href={url}
                    onClick={(event) => {
                      if (entry.revision && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
                        event.preventDefault();
                        void viewImage(entry, view);
                      }
                    }}
                  >
                    {viewNames[view]}
                  </a>
                ))}
                {'motion' in entry && entry.motion && <a href={entry.motion}>滚动录屏</a>}
                <a href={entry.source}>来源 · {entry.date}</a>
              </p>
              {entry.story && (
                <details className="reference-card reference-story" open={story || undefined}>
                  <summary>{entry.story.coverage === 'full' ? '整页叙事' : '区块叙事 · 部分归档'}</summary>
                  <p>{entry.story.thesis}</p>
                  <ol>
                    {entry.story.sections.map(section => (
                      <li key={section.title}>
                        <strong>{section.title} · {section.position}</strong>
                        <p>{section.question}</p><p>{section.evidence}</p><p>下一段 · {section.transition}</p>
                      </li>
                    ))}
                  </ol>
                  {entry.story.handoffs.map(handoff => (
                    <p key={handoff.destination}><a href={handoff.destination}>{handoff.action}</a> · {handoff.purpose}<br />{handoff.evidence}</p>
                  ))}
                </details>
              )}
              {entry.design && (
                <details className="reference-card">
                  <summary>设计卡</summary>
                  {Object.entries(entry.design)
                    .filter(([, v]) => v.length > 0)
                    .map(([label, v]) => (
                      <div key={label}>
                        <strong>
                          {{
                            observation: '画面观察',
                            purpose: '适用场景',
                            adaptation: '可借鉴做法',
                            caution: '取舍',
                            coverage: '证据范围',
                            sections: '区块顺序',
                            mobile: '手机呈现',
                            motion: '动效',
                            palette: '配色',
                          }[label] ?? label}
                        </strong>
                        {Array.isArray(v) ? (
                          <ul>
                            {v.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        ) : (
                          <p>{v}</p>
                        )}
                      </div>
                    ))}
                </details>
              )}
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <dialog
          className="reference-preview"
          ref={dialog}
          aria-label={preview.title}
          onClose={() => setPreview(null)}
        >
          <form method="dialog">
            <strong>{preview.title}</strong>
            <button>关闭</button>
          </form>
          <img src={preview.url} alt={preview.title} />
        </dialog>
      )}
      {!cases.length && (
        <button className="library-secondary" type="button" onClick={() => update('', '', false)}>
          清除搜索和筛选
        </button>
      )}
      <section className="guide-section">
        <h2>查找更多参考</h2>
        <p className="reference-views">
          {catalog.directories.map((d) => (
            <a key={d.url} href={d.url}>
              {d.name} · {d.focus}
            </a>
          ))}
        </p>
        <a href={catalog.directories[0].source}>目录来源 · design-inspo</a>
      </section>
    </>
  );
}
