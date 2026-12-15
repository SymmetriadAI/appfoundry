import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { Button } from '../components/ui/button';
import { ControlError, getToken, liveControl, tokenKey, type DesignReviews, type DesignReviewStatus } from '../lib/control';
import { currentLocale, t } from '../lib/locale';
import { catalogHref, englishSummary, preview, searchStyles, styles, type Style } from './catalog';
import { MotionDemo } from './MotionDemo';
import { CaseThumbnail, matchingCases, ReviewImage, TaskNotes, tasks, taskText } from './TaskCases';

const kinds = { all: '全部类型', product: '网页设计', landing: '落地页', ui: '视觉风格', motion: '动效' };
const filters = { pending: '待筛', approved: '精选', excluded: '排除', all: '全部素材' };
type Task = typeof tasks[number];
type Entry = Style | Task;
type Decision = { id: string; status: DesignReviewStatus; note: string };
type Change = Decision | { mode: DesignReviews['mode'] };
const entries: Entry[] = [...styles, ...tasks];
const kind = (entry: Entry) => 'kind' in entry ? entry.kind : entry.surface as 'product' | 'landing';
const title = (entry: Entry) => 'kind' in entry ? (currentLocale() === 'en' ? entry.name : entry.zh) : taskText(entry).task;

function Sample({ entry }: { entry: Entry }) {
  if (!('kind' in entry)) return <div className="task-notes">
    <ReviewImage item={entry} />
    <details className="case-observations">
      <summary>{t('查看设计分析')}</summary>
      <TaskNotes item={entry} />
    </details>
  </div>;
  const en = currentLocale() === 'en';
  return <div className="review-sample">
    <img src={preview(entry.id)} alt={en ? englishSummary(entry) : entry.visual.motif} width="960" height="480" />
    {entry.kind === 'motion' && <MotionDemo key={entry.id} id={entry.id} />}
    <p>{en ? englishSummary(entry) : entry.summary}</p>
    <dl>{(['fit', 'avoid'] as const).map(key => <div key={key}>
      <dt>{t(key === 'fit' ? '适合' : '慎用')}</dt>
      <dd lang="zh-CN">{entry[key].join('、')}</dd>
    </div>)}</dl>
    <div className="review-links">
      <a href={catalogHref('', 'all', entry.id)} target="_blank" rel="noreferrer">{t('完整指南')} ↗</a>
      {entry.examples.slice(0, 2).map(item =>
        <a key={item.url} href={item.url} target="_blank" rel="noreferrer">{item.title} ↗</a>)}
    </div>
  </div>;
}

function loadError(error: unknown) {
  if (error instanceof ControlError && (error.status === 401 || error.status === 403)) {
    if (error.status === 401) {
      try { sessionStorage.removeItem(tokenKey); } catch { /* Storage may be disabled. */ }
    }
    return 'login';
  }
  return error instanceof ControlError && error.status === 409 ? 'conflict' : 'network';
}

export function Review({ params, onUpdate }: { params: URLSearchParams; onUpdate: (href: string) => void }) {
  const [data, setData] = useState<DesignReviews>();
  const [failure, setFailure] = useState<ReturnType<typeof loadError> | 'catalog'>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; id?: string; status?: DesignReviewStatus }>();
  const [undo, setUndo] = useState<Decision>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const selectedRow = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLElement>(null);
  const request = useRef<AbortController | null>(null);
  const query = params.get('q') ?? '';
  const type = params.get('kind') ?? 'all';
  const filter = params.get('status') ?? (params.has('item') ? 'all' : 'pending');
  const status = (item: Entry) => data?.items[item.id]?.status ?? 'pending';
  const matching: Entry[] = [...searchStyles(query), ...matchingCases(query, 'all')];
  const scope = matching.filter(entry => type === 'all' || type === kind(entry));
  const count = (key: string) => key === 'all' ? scope.length : scope.filter(item => status(item) === key).length;
  const queue = scope.filter(entry => filter === 'all' || filter === status(entry));
  const entry = queue.find(item => item.id === params.get('item')) ?? queue[0];
  const index = queue.indexOf(entry);
  const saved = data?.items[entry?.id];
  const note = drafts[entry?.id] ?? saved?.note ?? '';
  const dirty = note !== (saved?.note ?? '');
  const reviewed = scope.length - count('pending');

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    onUpdate('./design-library.html?' + next.toString());
  }

  function select(id: string) {
    update({ item: id, status: filter });
  }

  async function load(controller: AbortController) {
    try {
      const result = await liveControl({ action: 'design_reviews' }, controller.signal, getToken());
      setData(result);
      setFailure(undefined);
    } catch (error) {
      if (!controller.signal.aborted) {
        const reason = loadError(error);
        if (reason === 'login') setData(undefined);
        setFailure(reason === 'conflict' ? 'catalog' : reason);
      }
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    queueMicrotask(() => { if (!controller.signal.aborted) void load(controller); });
    return () => request.current?.abort();
  }, []);
  useEffect(() => {
    if (!entry) return;
    const row = selectedRow.current;
    if (row && row.parentElement) {
      const list = row.parentElement;
      if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
      if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
      }
    }
  }, [entry, data]);

  async function refresh() {
    setBusy(true);
    setUndo(undefined);
    setNotice(undefined);
    if (entry && data) update({ status: 'all', item: entry.id });
    request.current = new AbortController();
    await load(request.current);
    setBusy(false);
  }

  async function save(change: Change, revert = false) {
    if (!data || busy || failure) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(undefined);
    setUndo(undefined);
    try {
      const result = await liveControl({ action: 'review_design', expectedRevision: data.revision, ...change },
        controller.signal, getToken());
      setData(result);
      if ('mode' in change) {
        setNotice({ text: '推荐方式已保存' });
        return;
      }
      const { id, status: next } = change;
      const previous = data.items[id];
      const item = entries.find(candidate => candidate.id === id)!;
      setDrafts(drafts => {
        const remaining = { ...drafts };
        delete remaining[id];
        return remaining;
      });
      if (revert) {
        setNotice({ text: '已撤销上次筛选' });
        update({ item: id, status: 'all', ...(!scope.includes(item) && { kind: '', q: '' }) });
      } else {
        setUndo({ id, status: previous?.status ?? 'pending', note: previous?.note ?? '' });
        setNotice({ text: '已保存「{0}」为{1}', id, status: next });
        if (next !== status(item)) {
          const following = queue[index + 1] ?? queue[0];
          select(following?.id ?? '');
        }
      }
      if (detail.current && detail.current.getBoundingClientRect().top < 0) {
        detail.current.scrollIntoView({ block: 'start' });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = loadError(error);
      if (reason === 'login') setData(undefined);
      setFailure(reason);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const error = failure && <div className="review-error" role="alert">
    {failure === 'login' ? <a href="/">{t('请先到工作台登录，再回到人工筛选。')}</a> :
      failure === 'catalog' ? <a href={location.href}>{t('素材版本已变化，请刷新页面。')}</a> : <>
      <span>{failure === 'conflict' ? t('筛选记录已变化。请载入最新结果，核对后再保存。') :
        t('未能确认筛选记录，请重新读取。')}</span>
      <Button variant="outline" disabled={busy} onClick={refresh}>{t('载入最新结果')}</Button>
    </>}
  </div>;
  if (!data) return error || <p className="library-result-count" role="status">{t('正在读取筛选记录…')}</p>;
  const disabled = busy || Boolean(failure);
  const empty = !entries.some(item => data.mode === 'only' ? status(item) === 'approved' : status(item) !== 'excluded');
  const message = <div className="review-message" role="status">
    {busy ? t('正在保存…') : notice && (notice.id && notice.status
      ? t(notice.text, title(entries.find(item => item.id === notice.id)!), t(filters[notice.status])) : t(notice.text))}
    {undo && <button type="button" onClick={() => save(undo, true)}>{t('撤销')}</button>}
  </div>;
  return <div className="review" aria-busy={busy}>
    <div className="review-summary">
      <div className="review-count">
        <strong>{t('已筛 {0} / {1}', reviewed, scope.length)}</strong>
        <progress value={reviewed} max={scope.length || 1} aria-label={t('筛选进度')} />
      </div>
      <div className="review-mode">
        <label>{t('新运行推荐方式')}
          <select value={data.mode} disabled={disabled}
            onChange={event => save({ mode: event.target.value as DesignReviews['mode'] })}>
            <option value="prefer">{t('优先精选')}</option>
            <option value="only">{t('仅用精选')}</option>
          </select>
        </label>
        <p className="meta">{data.mode === 'only' ? t('所有新运行只会收到相关的精选素材。') :
          t('所有新运行仍可使用待筛素材，排除项不再推荐。')}</p>
      </div>
    </div>
    {empty && <p className="review-warning" role="status">{t('当前没有可推荐的素材，新运行将跳过素材推荐。')}</p>}
    <div className="review-layout">
      <aside className="review-queue" aria-label={t('筛选队列')}>
        <div className="library-search"><Icon name="search" />
          <input type="search" placeholder={t('搜索风格、品牌或任务')} aria-label={t('搜索设计库')}
            value={query} disabled={busy} onChange={e => update({ q: e.target.value, item: '', status: filter })} />
        </div>
        <div className="review-filters">
          <select value={filter} disabled={busy} aria-label={t('筛选状态')}
            onChange={e => update({ status: e.target.value, item: '' })}>
            {Object.entries(filters).map(([key, label]) => <option key={key} value={key}>{t(label)} · {count(key)}</option>)}
          </select>
          <select value={type} disabled={busy} aria-label={t('素材类型')}
            onChange={e => update({ kind: e.target.value, item: '', status: filter })}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
          </select>
        </div>
        {entry && <select className="review-picker" aria-label={t('当前素材')} value={entry.id} disabled={busy}
          onChange={e => select(e.target.value)}>
          {queue.map(item => <option key={item.id} value={item.id}>{title(item)} · {t(filters[status(item)])}</option>)}
        </select>}
        <div className="review-list">
          {queue.map(item => <button key={item.id} disabled={busy} type="button" aria-current={item === entry || undefined}
            tabIndex={item === entry ? 0 : -1}
            onKeyDown={event => {
              const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
              if (!offset) return;
              event.preventDefault();
              if (queue[index + offset]) {
                select(queue[index + offset].id);
                requestAnimationFrame(() => selectedRow.current?.focus({ preventScroll: true }));
              }
            }}
            ref={item === entry ? selectedRow : undefined} onClick={() => select(item.id)}>
            {'kind' in item ? <img loading="lazy" src={preview(item.id)} alt="" width="72" height="36" /> : <CaseThumbnail item={item} />}
            <span>{title(item)}<small>{'kind' in item ? t(kinds[item.kind]) : item.title} · {t(filters[status(item)])}
              {data.items[item.id]?.changed && ' · ' + t('内容已更新')}</small></span>
          </button>)}
        </div>
      </aside>
      <article className="review-detail" ref={detail}>
        {entry ? <>
          <header>
            <div><div className="review-meta">{t(kinds[kind(entry)])}
              {!('kind' in entry) && ' · ' + entry.title}
              <span className="badge" data-tone={status(entry) === 'approved' ? 'success' : status(entry) === 'excluded' ? 'danger' : undefined}>
                {t(filters[status(entry)])}
              </span>
            </div>
            <h2 aria-live="polite">{title(entry)}</h2></div>
            <div className="review-pager">
              <Button variant="outline" size="icon" aria-label={t('上一项')} disabled={!index || busy}
                onClick={() => select(queue[index - 1].id)}><Icon name="back" /></Button>
              <span>{index + 1} / {queue.length}</span>
              <Button variant="outline" size="icon" aria-label={t('下一项')} disabled={index === queue.length - 1 || busy}
                onClick={() => select(queue[index + 1].id)}><Icon name="arrow" /></Button>
            </div>
          </header>
          <div className="review-body">
            <Sample key={entry.id} entry={entry} />
            <div className="review-verdict">
              {saved?.changed && <p className="review-warning">{t('内容已更新，请重新核对。')}</p>}
              <h3>{t('筛选时看什么')}</h3>
              <p className="review-question">{'kind' in entry
                ? entry.reviewCheck[currentLocale() === 'en' ? 'en' : 'zh'] : taskText(entry).reviewCheck}</p>
              <label htmlFor="review-note">{t('筛选理由（可选）')}</label>
              <textarea id="review-note" key={entry.id} value={note} readOnly={disabled} maxLength={240} rows={3}
                onChange={e => setDrafts({ ...drafts, [entry.id]: e.target.value })} />
              <div className="review-note-meta">
                <span>{dirty && t('未保存')}</span><span>{note.length} / 240</span>
              </div>
              {dirty && saved?.note && <p className="meta">{t('当前记录为「{0}」', saved.note)}</p>}
              <div className="review-actions">
                <Button disabled={disabled || (status(entry) === 'approved' && !dirty)}
                  onClick={() => save({ id: entry.id, status: 'approved', note })}>
                  <Icon name="check" />{t('选为精选')}
                </Button>
                <Button variant="outline" disabled={disabled || (status(entry) === 'excluded' && !dirty && !saved?.changed)}
                  onClick={() => save({ id: entry.id, status: 'excluded', note })}>
                  <Icon name="cancel" />{t('排除推荐')}
                </Button>
                {(status(entry) !== 'pending' || dirty || saved?.changed) &&
                  <Button variant="ghost" disabled={disabled} onClick={() => save({ id: entry.id, status: 'pending', note })}>
                    {status(entry) === 'pending' ? t('保留待筛') : t('恢复待筛')}
                  </Button>}
              </div>
              {error || message}
            </div>
          </div>
        </> : <div className="empty">
          <h2>{scope.length > 0 && !count('pending') && filter === 'pending' ? t('待筛队列已清空') : t('没有匹配的素材')}</h2>
          {error || message}
          <Button variant="outline" onClick={() => update({ status: 'all', item: '', q: '', kind: '' })}>
            {t('查看全部素材')}
          </Button>
        </div>}
      </article>
    </div>
  </div>;
}
