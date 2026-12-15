import { useEffect, useRef, useState } from 'react';
import library from '../../../docs/design-guidelines/reference-library.json';
import { Button } from '../components/ui/button';
import { Icon } from '../components/Icon';
import { currentLocale, t } from '../lib/locale';
import { matches } from './catalog';
import taskNotes from './tasks.en.json';

const english: Record<string, Record<'task' | 'reviewCheck' | keyof typeof observations, string>> = taskNotes;
const cases = library.benchmarks.flatMap(({ title, url, domains, keywords, cases }) =>
  cases.map(item => ({
    ...item, title, url: 'sourceUrl' in item && typeof item.sourceUrl === 'string' ? item.sourceUrl : url,
    searchable: [title, ...domains, ...keywords, editionText('edition' in item ? item.edition : 1),
      item.task, item.capture.zh, item.capture.en, ...Object.values(english[item.id] ?? {}), ...item.keywords, item.compositionNotes,
      item.visualCraftNotes, item.motionNotes, item.avoidWhen, item.reviewCheck].join(' '),
  })));
type Task = typeof cases[number];
// Collection labels are for browsing and review only. They are not project keywords.
function editionText(edition: number) {
  return `第${edition}辑 Vol.${edition}`;
}

const observations = {
  compositionNotes: '构图', visualCraftNotes: '视觉细节', motionNotes: '交互反馈', avoidWhen: '慎用',
} as const;

export function taskText(item: Task) {
  return currentLocale() === 'en' ? english[item.id] : item;
}

export function TaskNotes({ item }: { item: Task }) {
  const content = taskText(item);
  return <dl>{Object.entries(observations).map(([field, label]) =>
    <div key={field}><dt>{t(label)}</dt><dd lang={currentLocale()}>{content[field as keyof typeof observations]}</dd></div>)}</dl>;
}

export function casesHref(query = '', surface = 'all', id?: string) {
  const params = new URLSearchParams({ view: 'cases' });
  if (query.trim()) params.set('q', query);
  if (surface !== 'all') params.set('surface', surface);
  if (id) params.set('case', id);
  return './design-library.html?' + params.toString();
}

export function taskSurface(params: URLSearchParams) {
  const surface = params.get('view') === 'cases' ? params.get('surface') : 'product';
  return surface === 'product' || surface === 'landing' ? surface : 'all';
}

// Vite emits only URL references in the bundle. Loading a card never requests its long capture.
const images = import.meta.glob<string>('../../../docs/design-guidelines/case-images/*/*.webp', {
  eager: true, query: '?url&no-inline', import: 'default',
});
const captureLabels: Record<string, string> = {
  full: '整页截图', section: '页面片段', archive: '首屏存档', frame: '演示截帧', official: '官方示例', screen: '界面截图',
};

function imageLabel(item: Task) {
  const { capture } = item;
  if ('device' in capture) return t(capture.device === 'tablet' ? '官方平板示例' : '官方手机示例');
  return t(captureLabels[capture.kind]);
}

function imageUrl(item: Task, thumbnail = false) {
  const name = item.id + (thumbnail ? '-thumb' : '') + '.webp';
  return images['../../../docs/design-guidelines/case-images/' + item.surface + '/' + name];
}

export function CaseThumbnail({ item, eager = false }: { item: Task; eager?: boolean }) {
  return <img className="case-thumbnail" src={imageUrl(item, true)} alt="" decoding="async"
    loading={eager ? 'eager' : 'lazy'} width="640" height="400" />;
}

function CaseSources({ item }: { item: Task }) {
  return <>
    <p className="case-observation">{currentLocale() === 'en' ? item.capture.en : item.capture.zh}</p>
    <div className="case-sources">
      <span>{imageLabel(item)} · {t(item.capture.kind === 'archive' ? '存档于 {0}' : '收录于 {0}', item.capture.date)}</span>
      <a href={item.capture.url} target="_blank" rel="noreferrer">{t('图片来源')} ↗</a>
      {item.url !== item.capture.url &&
        <a href={item.url} target="_blank" rel="noreferrer">{t('访问参考网站')} ↗</a>}
    </div>
  </>;
}

function CaseViewer({ item, close, position, move, reviewHref }: {
  item: Task; close: () => void; position?: string; move?: (offset: number) => void; reviewHref?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  function toggleZoom() {
    const element = canvas.current!;
    const offset = element.scrollTop / element.scrollHeight;
    setZoom(!zoom);
    requestAnimationFrame(() => {
      if (canvas.current === element) element.scrollTop = offset * element.scrollHeight;
    });
  }
  const content = taskText(item);
  const { width, height } = item.capture;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="case-viewer" ref={ref} aria-label={item.title + ' · ' + content.task}
    onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => {
      if (!move || zoom || event.metaKey || event.altKey || event.ctrlKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        move(event.key === 'ArrowRight' ? 1 : -1);
      }
    }}>
    <div className="case-tools">
      <strong aria-live="polite">{item.title}<span className="sr-only"> · {content.task}</span></strong>
      {move && <div className="case-pager">
        <Button variant="ghost" size="icon" aria-label={t('上一项')} onClick={() => move(-1)}><Icon name="back" /></Button>
        <span>{position}</span>
        <Button variant="ghost" size="icon" aria-label={t('下一项')} onClick={() => move(1)}><Icon name="arrow" /></Button>
      </div>}
      <Button variant="outline" onClick={toggleZoom}>
        {zoom ? t('适应窗口') : t('原始尺寸')}
      </Button>
      <Button variant="ghost" size="icon" aria-label={t('关闭预览')} onClick={close}><Icon name="cancel" /></Button>
    </div>
    <div className="case-content" key={item.id} data-zoom={zoom || undefined}>
      <div ref={canvas} className="case-canvas" role="region" aria-label={t('截图预览')}>
        <img src={imageUrl(item)} width={width} height={height}
          alt={item.title + ' · ' + imageLabel(item) + ' · ' + content.task} />
      </div>
      <div className="case-aside task-notes">
        <h2 lang={currentLocale()}>{content.task}</h2>
        <CaseSources item={item} />
        {reviewHref && <Button asChild><a href={reviewHref}><Icon name="check-circle" />{t('筛选此素材')}</a></Button>}
        <h3 className="case-advice">{t('设计建议')}</h3>
        <TaskNotes item={item} />
        <h3>{t('筛选时看什么')}</h3>
        <p className="review-question">{content.reviewCheck}</p>
      </div>
    </div>
  </dialog>;
}

export function ReviewImage({ item }: { item: Task }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="review-image" type="button" onClick={() => setOpen(true)} aria-haspopup="dialog">
      <CaseThumbnail item={item} eager />
      <span><Icon name="search" />{t('放大查看')}</span>
    </button>
    <CaseSources item={item} />
    {open && <CaseViewer item={item} close={() => setOpen(false)} />}
  </>;
}

// The first row shows different tasks and brands. This order never affects worker recommendations.
const openings = new Map([
  'openstreetmap-directions-walking', 'linear-app-issue-list', 'chrome-music-lab-song-grid',
  'playdate-handheld-crank', 'mplus-museum-programme', 'xiaoyuzhou-podcast-download',
  'airbnb-stays-compare', 'wechat-reading-charts', 'figma-suite-selection',
  'raycast-launcher-preview', 'field-studio-installations', 'airbnb-stays-destination',
].map((id, index) => [id, index]));
export const tasks = [...cases].sort((a, b) =>
  (openings.get(a.id) ?? openings.size) - (openings.get(b.id) ?? openings.size));

export function matchingCases(query: string, surface: string) {
  // An exact brand query should not return a different product that mentions its integration.
  const normalized = query.trim().normalize('NFKC').toLowerCase();
  const brand = tasks.find(task => task.title.toLowerCase() === normalized);
  return tasks.filter(task => (surface === 'all' || surface === task.surface) &&
    (brand ? task.title === brand.title : matches(query, task.searchable)));
}

export function TaskCases({ params, onUpdate }: {
  params: URLSearchParams; onUpdate: (href: string) => void;
}) {
  const query = params.get('q') ?? '';
  const surface = taskSurface(params);
  const visible = matchingCases(query, surface);
  const index = visible.findIndex(item => item.id === params.get('case'));
  const active = visible[index];
  function close() {
    onUpdate(casesHref(query, surface));
    requestAnimationFrame(() => document.getElementById('case-' + active.id)?.querySelector('button')?.focus());
  }
  function move(offset: number) {
    const next = visible[(index + offset + visible.length) % visible.length];
    onUpdate(casesHref(query, surface, next.id));
  }
  if (!visible.length) return <div className="library-empty">
    <h2>{t('没有匹配的案例')}</h2>
    <button type="button" className="library-secondary" onClick={() => {
      onUpdate(casesHref('', surface));
      document.getElementById('style-search')?.focus();
    }}>{t('清除搜索和筛选')}</button>
  </div>;

  return <>
    <ul className="task-cases">
      {visible.map((item, i) => <li key={item.id} id={'case-' + item.id}>
        <button className="case-card" type="button" aria-haspopup="dialog"
          onClick={() => onUpdate(casesHref(query, surface, item.id))}>
          <CaseThumbnail item={item} eager={i < 3} />
          <span className="case-caption">
            <span className="case-title">
              <strong lang="en">{item.title}</strong>
              <small>{surface === 'all' ? t(item.surface === 'landing' ? '落地页' : '产品界面') : imageLabel(item)}</small>
            </span>
            <span lang={currentLocale()}>{taskText(item).task}</span>
          </span>
        </button>
      </li>)}
    </ul>
    {active && <CaseViewer item={active} close={close}
      position={index + 1 + ' / ' + visible.length} move={visible.length > 1 ? move : undefined}
      reviewHref={'./design-library.html?' + new URLSearchParams({
        view: 'review', item: active.id, kind: active.surface, ...(query.trim() && { q: query }),
      })} />}
  </>;
}
