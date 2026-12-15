import { t } from '../lib/locale';
import { useId, useState, type ReactNode } from 'react';
import type { ControlError, RunStatus, StageStatus } from '../lib/control';
import { RouteLink } from '../lib/navigation';
import { timestamp } from '../lib/presentation';
import { Icon, type IconName } from './Icon';
import { Button } from './ui/button';

type Status = RunStatus | StageStatus | 'passed' | 'rejected';
type Tone = 'neutral' | 'active' | 'warning' | 'danger' | 'success';
export const statusLabels: Record<Status, [string, Tone, IconName]> = {
  queued: ['排队中', 'neutral', 'clock'],
  pending: ['待运行', 'neutral', 'pending'],
  running: ['运行中', 'active', 'active'],
  waiting: ['待回答', 'warning', 'pause'],
  completed: ['已交付', 'success', 'check-circle'],
  succeeded: ['已完成', 'success', 'check'],
  failed: ['失败', 'danger', 'alert'],
  skipped: ['已跳过', 'neutral', 'skipped'],
  cancelled: ['已取消', 'neutral', 'cancel'],
  passed: ['验收通过', 'success', 'check-circle'],
  rejected: ['未通过', 'danger', 'alert'],
};

export function Badge({ status, prototypeReview, directionReview, requirementsReview }: {
  status: Status; prototypeReview?: boolean; directionReview?: boolean; requirementsReview?: boolean;
}) {
  const [label, tone, icon] = statusLabels[status] ?? statusLabels.pending;
  const waiting = requirementsReview ? '待确认规格' : directionReview ? '待选方向' : prototypeReview ? '待确认原型' : label;
  return <span className="badge" data-tone={tone}><Icon name={icon} />{t(status === 'waiting' ? waiting : label)}</span>;
}

export function Time({ value, split = false }: { value?: string | null; split?: boolean }) {
  const { day, clock, full } = timestamp(value);
  if (!full) return <span>—</span>;
  return <time dateTime={value ?? undefined} title={full}><span>{day}</span>{split ? <strong>{clock}</strong> : ` ${clock}`}</time>;
}

export function BackLink() {
  return <RouteLink className="back" href="/"><Icon name="back" />{t("返回工作台")}</RouteLink>;
}

export function Disclosure({ title, icon, extra, children, className = '', open, onToggle }: {
  title: string; icon: IconName; extra?: ReactNode; children: ReactNode; className?: string;
  open?: boolean; onToggle?: (open: boolean) => void;
}) {
  return <details className={`disclosure ${className}`} open={open}
    onToggle={onToggle && (event => onToggle(event.currentTarget.open))}>
    <summary><Icon name={icon} /><span>{title}</span>{extra}<Icon name="down" className="toggle" /></summary>
    <div className="disclosure-body">{children}</div>
  </details>;
}

export function Notice({ title, children, retry, tone = 'warning', announce = true }: {
  title: string; children?: ReactNode; retry?: () => void; tone?: Tone; announce?: boolean;
}) {
  return <div className="notice" data-tone={tone}>
    <Icon name={tone === 'success' ? 'check-circle' : 'info'} />
    <div role={announce ? 'status' : undefined}><strong>{title}</strong>{children && <p>{children}</p>}</div>
    {retry && <Button type="button" variant="outline" onClick={retry}>{t("重新读取")}</Button>}
  </div>;
}

export function ReadNotice({ error, readAt, target, reload }: {
  error?: ControlError; readAt?: number; target: string; reload: () => void;
}) {
  if (!error) return null;
  const missingRun = error.status === 404 && t(target) === t('运行详情');
  const title = missingRun ? t('找不到该运行')
    : readAt ? t("{0}刷新失败", t(target)) : t("无法读取{0}", t(target));
  return <Notice title={title} tone="danger" retry={reload}>
    {readAt ? t("可能已过期。上次成功读取于 {0}。", timestamp(new Date(readAt).toISOString()).full) : missingRun ? undefined : t(error.message)}
  </Notice>;
}

export function Loading({ children }: { children: ReactNode }) {
  return <div className="panel loading" aria-busy="true"><p role="status"><Icon name="clock" />{children}</p></div>;
}

export function Copy({ label, value, icon = 'copy' }: { label: string; value: string; icon?: IconName }) {
  const [status, setStatus] = useState<'idle' | 'done' | 'manual'>('idle');
  const id = useId();
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('done');
    } catch {
      setStatus('manual');
    }
  }

  return <div className="copy-control">
    <Button variant="outline" type="button" onClick={() => void copy()} aria-describedby={status !== 'idle' ? id : undefined}>
      <Icon name={icon} />{t('复制{0}', label)}
    </Button>
    <span id={id} role="status" className={status === 'idle' ? 'sr-only' : 'meta'}>
      {status === 'done' ? t("已复制{0}", label) : status === 'manual' ? t("请手动复制{0}", label) : ''}
    </span>
    {status === 'manual' && <input aria-label={label} readOnly value={value} onFocus={event => event.currentTarget.select()} />}
  </div>;
}
