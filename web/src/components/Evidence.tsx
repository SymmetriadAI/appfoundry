import { t, useLocale } from '../lib/locale';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge, Time } from './Common';
import { Icon } from './Icon';
import { Button } from './ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { ControlError, type Artifact, type ArtifactContent, type ControlClient, type Model, type Run, type Stage } from '../lib/control';
import { timestamp, verificationState } from '../lib/presentation';

const tabs = [
  { id: 'artifacts', label: '产物' }, { id: 'logs', label: '阶段日志' }, { id: 'activity', label: '全部动态' },
] as const;
export type EvidenceTab = typeof tabs[number]['id'];
export type EvidenceRequest = { artifactId: string };

function verificationReports(run: Run, verifyId: string) {
  return (run.artifacts ?? []).filter(file => file.stage === verifyId && /(?:^|\/)verification\.json$/i.test(file.path))
    .reverse().sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0));
}

export function latestVerificationReport(run: Run, verifyId: string) {
  return verificationReports(run, verifyId)[0];
}

const rasterTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
function artifactBytes(content: ArtifactContent) {
  return content.encoding === 'base64' ? Uint8Array.from(atob(content.content), value => value.charCodeAt(0)) : content.content;
}

function artifactBlob(content: ArtifactContent) {
  return new Blob([artifactBytes(content)], { type: 'application/octet-stream' });
}

function matchesRaster(bytes: Uint8Array, mime: string) {
  const ascii = (value: string, offset = 0) =>
    [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  switch (mime) {
    case 'image/png':
      return [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
    case 'image/jpeg':
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case 'image/webp':
      return ascii('RIFF') && ascii('WEBP', 8);
    case 'image/gif':
      return ascii('GIF87a') || ascii('GIF89a');
    case 'image/avif': {
      if (bytes.length < 16 || !ascii('ftyp', 4)) return false;
      const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      if (size < 16 || size > bytes.length || size % 4 !== 0) return false;
      const isAvifBrand = (offset: number) => ascii('avif', offset) || ascii('avis', offset);
      if (isAvifBrand(8)) return true;
      for (let offset = 16; offset < size; offset += 4) {
        if (isAvifBrand(offset)) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

function RasterPreview({ blob, label, onFailure, onReady }: {
  blob: Blob; label: string; onFailure: () => void; onReady?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const zoom = useRef<HTMLDialogElement>(null);
  const enlarged = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(blob);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  if (onReady) return <>
    <button className="study-preview" type="button" aria-label={t('放大查看 {0}', label)} aria-haspopup="dialog"
      onClick={() => {
        if (enlarged.current && image.current) enlarged.current.src = image.current.src;
        zoom.current?.showModal();
      }}>
      <img ref={image} alt={label} onError={onFailure} onLoad={onReady} />
    </button>
    <dialog ref={zoom} className="study-zoom" aria-label={label}>
      <div><strong>{label}</strong><Button type="button" variant="outline" onClick={() => zoom.current?.close()}>{t('关闭预览')}</Button></div>
      <img ref={enlarged} alt={label} />
    </dialog>
  </>;
  return <img ref={image} alt={label} onError={onFailure} />;
}

type Preview = { kind: 'text'; text: string } | { kind: 'image'; blob: Blob } |
  { kind: 'unsupported' } | { kind: 'error'; message: string };

function ArtifactPreview({ client, runId, artifactId, label, access, deny, retry, onReady }: {
  client: ControlClient; runId: string; artifactId: string; label: string;
  access: AbortController; deny: (access: AbortController) => void; retry: () => void; onReady?: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, access.signal]);
    void (async () => {
      try {
        const content = await client({ action: 'artifact', runId, artifactId }, signal);
        if (signal.aborted) return;
        const mime = content.mime.split(';', 1)[0].toLowerCase();
        let result: Preview;
        if (rasterTypes.has(mime)) {
          const bytes = artifactBytes(content);
          result = typeof bytes !== 'string' && matchesRaster(bytes, mime)
            ? { kind: 'image', blob: new Blob([bytes], { type: mime }) }
            : { kind: 'error', message: '产物内容与声明的图片格式不符。' };
        } else if (content.encoding === 'utf8' || /^(text\/|application\/(json|yaml))/.test(mime)) {
          const value = content.encoding === 'utf8' ? content.content : await artifactBlob(content).text();
          result = { kind: 'text', text: value };
        } else {
          result = { kind: 'unsupported' };
        }
        if (!signal.aborted) setPreview(result);
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
        if (error instanceof ControlError && error.status === 403) deny(access);
        else setPreview({ kind: 'error', message: error instanceof ControlError ? error.message : '无法读取此产物。' });
      }
    })();
    return () => controller.abort();
  }, [client, runId, artifactId, access, deny]);

  if (!preview) return <p role="status" aria-busy="true">{t("正在读取产物")}</p>;
  if (preview.kind === 'text') {
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The overflow region needs keyboard scrolling.
    return <pre tabIndex={0} aria-label={t("{0}的原文", label)}>{preview.text}</pre>;
  }
  if (preview.kind === 'image') return <RasterPreview blob={preview.blob} label={label} onReady={onReady}
    onFailure={() => setPreview({ kind: 'error', message: '图片无法显示。' })} />;
  if (preview.kind === 'unsupported') return <p>{t("请下载此文件以查看。")}</p>;
  return <div className="actions">
    <p role="status">{t(preview.message)}</p>
    <Button variant="outline" type="button" onClick={retry}>{t("重新读取产物")}</Button>
  </div>;
}

export function StudyPreview({ client, runId, artifactId, label, onReady }: {
  client: ControlClient; runId: string; artifactId: string; label: string; onReady: () => void;
}) {
  const [access, setAccess] = useState<AbortController | null>(() => new AbortController());
  const [attempt, setAttempt] = useState(0);
  const deny = useCallback((rejected: AbortController) => {
    rejected.abort();
    setAccess(null);
  }, []);
  if (!access) return <div className="actions"><p role="status">{t('没有访问权限。')}</p>
    <Button type="button" variant="outline" onClick={() => setAccess(new AbortController())}>{t('重新读取产物')}</Button></div>;
  return <ArtifactPreview key={attempt} client={client} runId={runId} artifactId={artifactId} label={label}
    access={access} deny={deny} retry={() => setAttempt(n => n + 1)} onReady={onReady} />;
}

function ArtifactRow({ file, client, runId, open, onToggle, latest }: {
  file: Artifact; client: ControlClient; runId: string; open: boolean; onToggle: (open: boolean) => void; latest: boolean;
}) {
  const [download, setDownload] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [access, setAccess] = useState<AbortController | null>(() => new AbortController());
  const [attempt, setAttempt] = useState(0);
  const downloadRequest = useRef<AbortController>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const label = file.label || file.path;
  const previewId = `preview-${file.id}`;

  useLayoutEffect(() => () => downloadRequest.current?.abort(), []);

  const deny = useCallback((rejected: AbortController) => {
    if (rejected.signal.aborted) return;
    // Invalidate downloads and previews for this row before React commits the denial.
    rejected.abort();
    downloadRequest.current = null;
    setAccess(null);
    setDownload('');
    setDownloading(false);
  }, []);

  function retryPreview() {
    if (!access) {
      setAccess(new AbortController());
      if (!open) onToggle(true);
    } else {
      setAttempt(previous => previous + 1);
    }
    previewButton.current?.focus();
  }

  async function readDownload() {
    if (!access || access.signal.aborted || downloadRequest.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, access.signal]);
    downloadRequest.current = controller;
    setDownload('');
    setDownloading(true);

    try {
      const content = await client({ action: 'artifact', runId, artifactId: file.id }, signal);
      if (signal.aborted) return;
      const url = URL.createObjectURL(artifactBlob(content));
      const link = document.createElement('a');
      link.href = url;
      link.download = content.filename || file.path.split('/').at(-1) || 'artifact';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15_000);
      setDownload('已准备下载');
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      if (error instanceof ControlError && error.status === 403) deny(access);
      else setDownload(error instanceof ControlError ? error.message : '无法读取此产物。');
    } finally {
      if (downloadRequest.current === controller) {
        downloadRequest.current = null;
        if (!signal.aborted) setDownloading(false);
      }
    }
  }

  return <li className="artifact">
    <div className="artifact-summary">
      <span className="file-sign"><Icon name="file" /></span>
      <div className="file-copy">
        <strong className="file-title">{label}</strong>
        {file.label && file.label !== file.path && <code>{file.path}</code>}
        {(latest || file.createdAt) && <span className="meta">
          {latest && t('最新')}{latest && file.createdAt && ' · '}{file.createdAt && <Time value={file.createdAt} />}
        </span>}
      </div>
      <Button ref={previewButton} className="artifact-preview-button" data-artifact={file.id} variant="outline" type="button"
        aria-expanded={open} aria-controls={open ? previewId : undefined}
        onClick={() => !open && !access ? retryPreview() : onToggle(!open)}>{open ? t('关闭预览') : t('预览')}</Button>
      <Button className="artifact-download" variant="outline" size="icon-lg" type="button" disabled={downloading || !access}
        aria-label={t("下载 {0}", label)} onClick={() => void readDownload()}><Icon name="download" /></Button>
    </div>
    <p className={download || downloading ? 'artifact-feedback meta' : 'sr-only'} role="status">
      {downloading ? t('正在准备下载') : download && t(download)}
    </p>
    {(open || !access) && <div id={previewId} className="preview-body">
      {!access ? <div className="actions"><p role="status">{t("没有访问权限。")}</p>
        <Button variant="outline" type="button" onClick={retryPreview}>{t("重新读取产物")}</Button></div> :
        <ArtifactPreview key={attempt} client={client} runId={runId} artifactId={file.id} label={label}
          access={access} deny={deny} retry={retryPreview} />}
    </div>}
  </li>;
}

export function Artifacts({ files, runId, client, pinStage, requestedReport, latestReportId, gallery = false }: {
  gallery?: boolean; files: Artifact[]; runId: string; client: ControlClient; pinStage?: () => void;
  requestedReport?: EvidenceRequest; latestReportId?: string;
}) {
  const [selection, setSelection] = useState<{ request?: EvidenceRequest; opened: string[] }>();
  const opened = selection && selection.request === requestedReport ? selection.opened : requestedReport ? [requestedReport.artifactId] : [];
  if (!files.length) return <p className="empty-evidence">{t("这个阶段还没有产物")}</p>;
  const groupOpen = files.every(file => opened.includes(file.id));
  return <>{gallery && <Button type="button" variant="outline" aria-expanded={groupOpen}
    onClick={() => setSelection({ request: requestedReport, opened: groupOpen ? [] : files.map(file => file.id) })}>
    {t(groupOpen ? '收起本组图片' : '展开本组图片')}</Button>}
    <ul className={gallery ? 'artifact-list review-gallery' : 'artifact-list'}>{files.map(file =>
    <ArtifactRow key={file.id} file={file} client={client} runId={runId} open={opened.includes(file.id)}
      latest={latestReportId === file.id} onToggle={open => {
        if (open) pinStage?.();
        setSelection({ request: requestedReport, opened: open ? [...opened, file.id] : opened.filter(id => id !== file.id) });
      }} />)}</ul></>;
}

const Events = memo(function Events({ logs, stage, labels }: {
  logs: Run['events']; stage?: string; labels: Map<string, string>;
}) {
  useLocale();
  const visible = (logs ?? []).filter(event => !stage || stage === event.stage).reverse()
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (!visible.length) return <p className="empty-evidence">{stage ? t('暂无阶段日志') : t('暂无运行动态')}</p>;
  return <ol className="events" aria-label={t("最新事件在前")}>{visible.map((event, index) =>
    <li key={event.id ?? `${event.at}-${event.type}-${visible.length - index}`}>
      <Time value={event.at} />
      <div>{!stage && event.stage && <small className="meta">{t(labels.get(event.stage) ?? event.stage)}</small>}
        <p>{event.message || event.type}</p></div>
    </li>)}</ol>;
});

function Verification({ run, verifyId, repairId, onReport, report }: {
  run: Run; verifyId: string; repairId: string; onReport: () => void; report?: Artifact;
}) {
  const record = run.verification;
  const { repairing, activeVerification, oldRecord } = verificationState(run, verifyId, repairId);
  const loop = record && !record.passed && (repairing || Boolean(run.repairCount) || (activeVerification && oldRecord));
  const motion = record?.evidence?.flatMap(item => item.motion ?? []) ?? [];
  return <section className="verify-block" aria-label={t("验收结果")}>
    {!record ? <span className="meta">{t("暂无验收结果")}</span> : <>
      <div className="verify-header">
        <div className="verify-title"><Icon name="check-circle" /><strong>{oldRecord ? t('上次验收') : t('验收结果')}</strong>
          <Badge status={record.passed ? 'passed' : 'rejected'} /></div>
        {(record.at || record.recordedAt) && <span className="meta"><Time value={record.at ?? record.recordedAt} /></span>}
      </div>
      {record.summary && <p className="evidence-prose">{record.summary}</p>}
      {motion.length > 0 && <details>
        <summary>{t('浏览器动效观测')}</summary>
        {motion.map((sample, index) => <div key={index}>
          <p><strong>{sample.reducedMotion ? t('减弱动态') : t('正常动态')}</strong>
            {' · '}{t('采样时同时运行的动画最多 {0} 个', sample.activeAnimationCount)}
            {' · '}{sample.exercised ? t('已操作页面') : t('仅页面采样')}</p>
          {sample.findings.length > 0 && <ul>{sample.findings.map((item, i) =>
            <li className="evidence-prose" key={i}>{item.element} {item.detail}</li>)}</ul>}
        </div>)}
      </details>}
      {record.review?.reused && <p className="meta">{t('代码和验收证据未变，沿用上次审查结果。')}</p>}
      {!!record.review?.resolvedIds?.length && <p className="meta">{t('本轮已解决 {0} 项', record.review.resolvedIds.length)}</p>}
      {!!record.review?.findings?.length && <details>
        <summary>{t('待解决问题（{0}）', record.review.findings.length)}</summary>
        <ul>{record.review.findings.map((finding, index) => <li key={finding.id ?? index} className="evidence-prose">
          {finding.status && <strong>{finding.status === 'open' ? t('仍未解决') : t('新增问题')} · </strong>}
          <code>{finding.criterionId}</code> {finding.message}
        </li>)}</ul>
      </details>}
      {!!record.review?.suggestions?.length && <details>
        <summary>{t('改进建议（不阻塞交付）')}</summary>
        <ul>{record.review.suggestions.map((note, index) => <li key={index}>{note}</li>)}</ul>
      </details>}
      {loop && <div className="repair-route">
        <span>{t("验证失败")}</span><Icon name="chevron" />{repairing ? <strong>{t("修复中")}</strong> : <span>{run.stages?.[repairId]?.status === 'succeeded' ? t('修复完成') : t('修复')}</span>}
        <Icon name="chevron" />{activeVerification ? <strong>{run.status === 'queued' ? t('待复验') : t('复验中')}</strong> : <span>{t("复验")}</span>}
        {typeof run.repairCount === 'number' && typeof run.maxRepairs === 'number' && <span>{t('· 已完成 {0} / {1} 轮', run.repairCount, run.maxRepairs)}</span>}
      </div>}
    </>}
    {report && <button className="verify-link" type="button" onClick={onReport}>{t("查看验收报告")}<Icon name="chevron" /></button>}
  </section>;
}

export function Evidence({ run, stage, labels, defaults, client, tab, changeTab, pinStage, verifyId, repairId, showStages, requestedReport }: {
  run: Run; stage: Stage; labels: Map<string, string>; defaults?: Model; client: ControlClient;
  tab: EvidenceTab; changeTab: (tab: EvidenceTab) => void; pinStage: () => void;
  verifyId: string; repairId: string; showStages: () => void; requestedReport?: EvidenceRequest;
}) {
  const section = useRef<HTMLElement>(null);
  const reportFocus = useRef<string>(null);
  const entry = run.stages?.[stage.id];
  const model = entry?.model ?? run.models?.[stage.id] ?? defaults;
  const stageFiles = (run.artifacts ?? []).filter(file => file.stage === stage.id);
  const reports = stage.id === verifyId ? verificationReports(run, verifyId) : [];
  const reportIds = new Set(reports.map(file => file.id));
  const files = [...reports, ...stageFiles.filter(file => !reportIds.has(file.id))];
  const report = reports[0];
  const failedStageInHeader = run.status === 'failed' && run.currentStage === stage.id;
  const repeatsReportSummary = stage.id === verifyId && Boolean(run.verification?.summary) &&
    entry?.summary === run.verification?.summary;
  const stageSummary = failedStageInHeader || repeatsReportSummary ? stage.description : entry?.summary || stage.description;

  useLayoutEffect(() => {
    if (stage.id !== verifyId || !requestedReport || tab !== 'artifacts') return;
    const frame = requestAnimationFrame(() => {
      section.current?.querySelector<HTMLButtonElement>(`[data-artifact="${CSS.escape(requestedReport.artifactId)}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedReport, stage.id, tab, verifyId]);

  useLayoutEffect(() => {
    const id = reportFocus.current;
    if (id && tab === 'artifacts') {
      const frame = requestAnimationFrame(() => {
        section.current?.querySelector<HTMLButtonElement>(`[data-artifact="${CSS.escape(id)}"]`)?.focus();
        reportFocus.current = null;
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [tab]);

  function focusReport() {
    if (!report) return;
    pinStage();
    if (tab === 'artifacts') {
      section.current?.querySelector<HTMLButtonElement>(`[data-artifact="${CSS.escape(report.id)}"]`)?.focus();
    } else {
      reportFocus.current = report.id;
      changeTab('artifacts');
    }
  }

  return <section ref={section} id="stage-evidence" className="panel evidence" aria-labelledby="evidence-title">
    <div className="evidence-header">
      <Button variant="ghost" className="return-stages" type="button" onClick={showStages}><Icon name="back" />{t("返回阶段列表")}</Button>
      <div className="evidence-heading"><h2 id="evidence-title" tabIndex={-1}>{t(stage.label)}</h2><Badge directionReview={stage.id === 'design'} prototypeReview={stage.id === 'prototype'}
        requirementsReview={!!run.requirementsReview} status={entry?.status ?? 'pending'} /></div>
      {stageSummary && <p className="evidence-summary evidence-prose">{stageSummary === stage.description ? t(stageSummary) : stageSummary}</p>}
      <div className="stage-meta meta">
        {model && <span>{t("模型 ")}<code>{model.model} · {model.effort}</code></span>}
        {!!entry?.attempt && <span>{t('第 {0} 次尝试', entry.attempt)}</span>}
        {entry?.startedAt && <span>{t("开始于 ")}<time dateTime={entry.startedAt} title={timestamp(entry.startedAt).full}>{timestamp(entry.startedAt).clock}</time></span>}
        {entry?.finishedAt && <span>{t("结束于 ")}<time dateTime={entry.finishedAt} title={timestamp(entry.finishedAt).full}>{timestamp(entry.finishedAt).clock}</time></span>}
      </div>
    </div>
    {stage.id === verifyId && !failedStageInHeader &&
      <Verification run={run} verifyId={verifyId} repairId={repairId} report={tab !== 'artifacts' ? report : undefined} onReport={focusReport} />}
    <Tabs value={tab} onValueChange={value => { pinStage(); changeTab(value as EvidenceTab); }} activationMode="manual">
      <TabsList variant="line" className="evidence-tabs" aria-label={t("阶段证据")}>
        {tabs.map(item => <TabsTrigger key={item.id} value={item.id}>{t(item.label)}</TabsTrigger>)}
      </TabsList>
      <TabsContent className="evidence-content" value="artifacts">
        {tab === 'artifacts' && <Artifacts key={stage.id} files={files} runId={run.id} client={client} pinStage={pinStage}
          requestedReport={stage.id === verifyId ? requestedReport : undefined} latestReportId={reports.length > 1 ? report?.id : undefined} />}
      </TabsContent>
      <TabsContent className="evidence-content" value="logs">
        {tab === 'logs' && <Events logs={run.events} stage={stage.id} labels={labels} />}
      </TabsContent>
      <TabsContent className="evidence-content" value="activity">
        {tab === 'activity' && <Events logs={run.events} labels={labels} />}
      </TabsContent>
    </Tabs>
  </section>;
}
