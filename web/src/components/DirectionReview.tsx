import { useState } from 'react';
import { t } from '../lib/locale';
import type { ControlClient, Direction, Mutation, Run } from '../lib/control';
import { StudyPreview } from './Evidence';
import { Button } from './ui/button';
import { Icon } from './Icon';

export function DirectionReview({ run, client, busy, mutate }: {
  run: Run; client: ControlClient; busy?: string; mutate: (input: Mutation) => Promise<Run | undefined>;
}) {
  const review = run.directionReview!;
  const [choice, choose] = useState<Direction>();
  const [scene, setScene] = useState(0);
  const [width, setWidth] = useState(0);
  const [loaded, setLoaded] = useState<string[]>([]);
  const files = new Map(run.artifacts?.filter(file => !file.draft && file.kind === 'image' &&
    file.stage === 'design' && file.stageAttempt === review.attempt).map(file => [file.path, file]));
  const scenes = (review.candidates[0]?.images.length ?? 0) / 2;
  const layout = width ? t('窄屏布局') : t('桌面布局');
  const options = review.candidates.map(item => {
    const file = files.get(item.images[2 * scene + width]);
    const ready = file && loaded.includes(file.id) && item.images.every(path => files.has(path));
    return { ...item, file, selectable: ready && item.eligible };
  });
  const valid = choice && options.some(item => item.id === choice && item.selectable);
  return <section className="panel follow-up direction-review" aria-labelledby="direction-heading" aria-busy={busy === 'review_direction'}>
    <div className="direction-header">
      <div>
        <h2 id="direction-heading">{t('选择视觉方向')}</h2>
        <p className="meta">{t('点击图片可放大。确认后，设计和原型将沿用所选方向。')}</p>
      </div>
      <div className="direction-tools">
        {scenes > 1 && <select aria-label={t('对比场景')} value={scene}
          onChange={event => { setScene(Number(event.target.value)); setLoaded([]); }}>
          {Array.from({ length: scenes }, (_, index) =>
            <option key={index} value={index}>{t('场景 {0}', index + 1)}</option>)}
        </select>}
        <div className="direction-width" role="group" aria-label={t('对比宽度')}>
          {[t('桌面布局'), t('窄屏布局')].map((name, index) =>
            <button key={index} type="button" aria-pressed={width === index}
              onClick={() => { if (index !== width) { setWidth(index); setLoaded([]); } }}>{name}</button>)}
        </div>
      </div>
    </div>
    <div className="direction-options" data-narrow={Boolean(width)}>
      {options.map(({ id, file, signature, nextSteps, score, blocker, eligible, selectable }) => {
        const name = t('方向 {0}', id);
        return <article key={id} data-selected={choice === id}>
          <label>
            <input type="radio" name="direction" checked={choice === id} disabled={!!busy || !selectable} onChange={() => choose(id)} />
            <strong>{name}</strong>
            {review.recommended === id && <span>{t('推荐')}</span>}
            {!eligible && <span className="ineligible">{t('未通过')}</span>}
            <small>{score.toFixed(2)} / 5</small>
          </label>
          <div className="direction-image">
            {file ? <StudyPreview key={file.id} runId={run.id} client={client} artifactId={file.id}
              label={name + ' · ' + layout + (scenes > 1 ? ' · ' + t('场景 {0}', scene + 1) : '')}
              onReady={() => setLoaded(ids => ids.includes(file.id) ? ids : [...ids, file.id])} />
              : <p role="status">{t('当前版本缺少可预览的页面截图。')}</p>}
          </div>
          <p>{signature}</p>
          {eligible ? <details><summary>{t('精修建议')}</summary><p>{nextSteps}</p></details> :
            <p className="ineligible">{blocker || t('未满足全部场景的设计要求。')}</p>}
        </article>;
      })}
    </div>
    <div className="direction-footer">
      <details><summary>{t('查看评审对比')}</summary><p>{review.comparison}</p></details>
      <Button type="button" disabled={!!busy || !valid}
        onClick={() => { if (choice && valid) void mutate({ action: 'review_direction', runId: run.id, expectedAttempt: review.attempt, choice }); }}>
        {busy === 'review_direction' ? t('正在提交') : choice ? t('确认方向 {0} 并继续', choice) : t('确认方向并继续')}<Icon name="arrow" />
      </Button>
    </div>
  </section>;
}
