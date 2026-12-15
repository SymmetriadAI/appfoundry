import { useState, type ReactNode } from 'react';
import { t } from '../lib/locale';

function renderSample(id: string): ReactNode {
  switch (id) {
    case 'functional-motion':
      return <i className="ms-popover"><b /><em /><em /></i>;
    case 'snappy-motion':
      return <i className="ms-pill" />;
    case 'spring-motion':
      return <i className="ms-chip" />;
    case 'tactile-motion':
      return <i className="ms-btn"><b /></i>;
    case 'fluid-motion':
      return <><i className="ms-blob" /><i className="ms-blob" /></>;
    case 'ambient-motion':
      return <><i className="ms-beacon" /><i className="ms-beacon-bar" /></>;
    case 'soft-spring-motion':
      return <><i className="ms-toast"><b /><em /></i><i className="ms-toast"><b /><em /></i></>;
    case 'staggered-motion':
      return <><i className="ms-row"><b /><em /></i><i className="ms-row"><b /><em /></i><i className="ms-row"><b /><em /></i></>;
    case 'cinematic-motion':
      return <i className="ms-frame"><b /><em /></i>;
    case 'scroll-motion':
      return <><i className="ms-chapter"><b /><em /></i><i className="ms-chapter"><b /><em /></i><i className="ms-chapter"><b /><em /></i></>;
    case 'kinetic-typography':
      return <span>TYPE</span>;
    case 'real-time-motion':
      return <><i className="ms-bar" /><i className="ms-bar" /><i className="ms-bar" /><i className="ms-bar" /></>;
    case 'stepped-motion':
      return <><i className="ms-pixel" /><i className="ms-pixel" /><i className="ms-pixel" /></>;
    case 'glitch-motion':
      return <span>SYNC_04</span>;
    case 'spatial-motion':
    default:
      return <><i className="ms-plane"><b /><em /></i><i className="ms-plane"><b /><em /></i><i className="ms-plane"><b /><em /></i></>;
  }
}

export function MotionDemo({ id }: { id: string }) {
  const [play, setPlay] = useState(0);
  return <div className="motion-demo">
    <div className="motion-demo-stage" data-style={id} aria-hidden="true">
      <div className="motion-sample" key={play} data-playing={play > 0 || undefined}>
        {renderSample(id)}
      </div>
    </div>
    {play > 0 && matchMedia('(prefers-reduced-motion: reduce)').matches && <span role="status">{t('已按减弱动态偏好展示静态示例。')}</span>}
    <button type="button" className="library-secondary" onClick={() => setPlay(value => value + 1)}>{t('播放动效')}</button>
  </div>;
}
