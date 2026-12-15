import { flushSync } from 'react-dom';
import { LanguageSelect } from './components/LanguageSelect';
import { t, useLocale } from './lib/locale';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Notice, ReadNotice, Time } from './components/Common';
import { Icon } from './components/Icon';
import { Button } from './components/ui/button';
import { ControlError, getToken, liveControl, tokenKey, type ControlClient, type Mutation, type Run } from './lib/control';
import { Navigation, RouteLink, type Navigate } from './lib/navigation';
import { runHref } from './lib/presentation';
import { usePoll } from './lib/usePoll';
import { persistPendingStarts, readPendingStarts, startKey } from './lib/pendingStarts';
import { initialDraft, NewRun, restoreDraft, type NewDraft } from './pages/NewRun';
import { RunDetail, type AnswerDraft } from './pages/RunDetail';
import { Workbench, emptyFilters, type Filters } from './pages/Workbench';

const newHref = '/?view=new';
const detailInterval = (run?: Run) => run && ['completed', 'cancelled', 'failed'].includes(run.status) ? 20_000 : 2_000;
const mutationFeedback = {
  start: '运行已创建',
  answer: '回答已提交',
  review_requirements: '规格确认结果已提交',
  review_direction: '已确认视觉方向',
  review_prototype: '原型确认结果已提交',
  models: '模型配置已保存',
  retry: '运行已重新排队',
  cancel: '运行已取消',
};

function currentHref() {
  const params = new URLSearchParams(location.search);
  const id = new URLSearchParams(location.hash.slice(1)).get('run') || params.get('run');
  if (id) return runHref(id);
  return params.get('view') === 'new' ? newHref : '/';
}

function Connect({ connect, invalid, pending, message }: {
  connect: (token: string) => void; invalid: boolean; pending: boolean; message?: string;
}) {
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!value.trim()) {
      input.current?.setCustomValidity(t('请输入访问令牌。'));
      input.current?.reportValidity();
      return;
    }
    connect(value.trim());
    setValue('');
  }

  return <form className="narrow panel auth-card" onSubmit={submit} aria-busy={pending}>
    <h1 tabIndex={-1}>{t("连接控制台")}</h1>
    <div className="field">
      <label htmlFor="token">{t("访问令牌")}</label>
      <input id="token" ref={input} type="password" required autoComplete="off" value={value}
        aria-invalid={invalid} aria-describedby={message ? 'auth-error' : undefined}
        onChange={event => {
          event.currentTarget.setCustomValidity('');
          setValue(event.target.value);
        }} />
      {message && <small id="auth-error" role="alert" className="field-error">{message}</small>}
    </div>
    <div className="actions"><Button type="submit" disabled={pending}>{pending ? t('正在连接') : t('连接')}</Button></div>
  </form>;
}

export default function App() {
  const locale = useLocale();
  const [href, setHref] = useState(currentHref);
  const [auth, setAuth] = useState<'required' | 'forbidden'>();
  const [authError, setAuthError] = useState<string>();
  const [authPending, setAuthPending] = useState(false);
  const [session, setSession] = useState(0);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [startRequests] = useState(readPendingStarts);
  const [recoveredDraft] = useState(() => restoreDraft([...startRequests.values()].at(-1)));
  const [draft, setDraft] = useState<NewDraft>(recoveredDraft);
  const [prototypeDrafts, setPrototypeDrafts] = useState(() => new Map<string, string>());
  const [answerDrafts, setAnswerDrafts] = useState(() => new Map<string, AnswerDraft>());
  const [mutation, setMutation] = useState<{ href: string; action: Mutation['action'] }>();
  const [notice, setNotice] = useState<{ href: string; message: string; detail?: string; failure?: boolean }>();
  const [listNeedsRefresh, setListNeedsRefresh] = useState(false);
  const [initialToken] = useState(getToken);
  const token = useRef(initialToken);
  const authority = useRef(new AbortController());
  const current = useRef(href);
  const routeTransition = useRef<ViewTransition | null>(null);
  const routeVisit = useRef(0);
  const pendingWrite = useRef<AbortController | null>(null);
  const connecting = useRef(false);
  const main = useRef<HTMLElement>(null);
  const returnPosition = useRef<{ scroll: number; id?: string; create?: boolean }>(null);
  const focusKey = useRef(href);
  const runId = new URL(href, location.origin).searchParams.get('run');
  const listKey = `list:${session}`;
  const detailKey = `run:${session}:${runId ?? ''}`;

  const revoke = useCallback((error: ControlError, hadToken: boolean) => {
    authority.current.abort();
    authority.current = new AbortController();
    if (error.status === 401) {
      token.current = '';
      try { sessionStorage.removeItem(tokenKey); } catch { /* session may be unavailable */ }
    }
    setSession(previous => previous + 1);
    setAuth(error.status === 401 ? 'required' : 'forbidden');
    setAuthError(hadToken || error.status === 403 ? error.message : undefined);
    setNotice(undefined);
  }, []);

  const client = useCallback<ControlClient>(async (input, signal) => {
    const authorized = authority.current;
    const combined = AbortSignal.any([authorized.signal, signal]);
    const access = token.current;
    try {
      return await liveControl(input, combined, access);
    } catch (error) {
      combined.throwIfAborted();
      if (error instanceof ControlError && (error.status === 401 || (error.status === 403 && input.action !== 'artifact'))) {
        revoke(error, Boolean(access));
      }
      throw error;
    }
  }, [revoke]);

  const readList = useCallback(async (signal: AbortSignal) => {
    const first = await client({ action: 'list' }, signal);
    const runs = [...first.runs];
    const seen = new Set<string>();
    let cursor = first.nextCursor;
    while (cursor) {
      if (seen.has(cursor)) throw new Error('分页游标无效。');
      seen.add(cursor);
      const page = await client({ action: 'list', cursor }, signal);
      runs.push(...page.runs);
      cursor = page.nextCursor;
    }
    return { ...first, runs };
  }, [client]);
  const readDetail = useCallback((signal: AbortSignal) => client({ action: 'get', runId: runId! }, signal), [client, runId]);
  const list = usePoll(listKey, !auth, runId ? 20_000 : href === newHref ? 20_000 : 5_000, readList);
  const detail = usePoll(detailKey, !auth && Boolean(runId), detailInterval, readDetail);
  const assigned = runId ? detail.data?.assignedWorker : undefined;
  const worker = assigned ?? list.data?.worker;
  const heartbeatError = assigned ? detail.error : list.error;
  const workerLabel = auth ? '连接状态未确认' : heartbeatError ? '连接中断' : !worker ? '连接状态未确认'
    : worker.online ? '执行器在线' : '执行器离线';
  const workbenchReady = href === '/' && Boolean(list.data || list.error);
  const action = notice?.href === href ? notice : undefined;
  const actionMessage = action ? t(action.message) + t(action.detail ?? '') : undefined;
  const busy = mutation && (mutation.href === href ? mutation.action : 'another-operation');

  const changeView = useCallback((next: string, direction: 'forward' | 'back' | 'replace') => {
    current.current = next;
    const visit = ++routeVisit.current;
    routeTransition.current?.skipTransition();
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      delete document.documentElement.dataset.navigation;
      setHref(next);
      return;
    }
    document.documentElement.dataset.navigation = direction;
    const transition = document.startViewTransition(() => {
      if (routeVisit.current === visit) flushSync(() => setHref(next));
    });
    routeTransition.current = transition;
    void transition.ready.catch(() => {});
    void transition.finished.finally(() => {
      if (routeTransition.current === transition) {
        routeTransition.current = null;
        if (routeVisit.current === visit) delete document.documentElement.dataset.navigation;
      }
    }).catch(() => {});
  }, []);

  const navigate = useCallback<Navigate>((next, options) => {
    if (current.current === next) return;
    if (current.current === '/') {
      returnPosition.current = { scroll: window.scrollY, id: options?.id, create: options?.create };
    }
    const fromWorkbench = current.current === '/' || history.state?.fromWorkbench === true;
    const state = { fromWorkbench: next !== '/' && fromWorkbench };
    if (next === '/' && fromWorkbench) {
      history.back();
      return;
    }
    history[options?.replace ? 'replaceState' : 'pushState'](state, '', next);
    changeView(next, next === '/' ? 'back' : options?.replace ? 'replace' : 'forward');
  }, [changeView]);

  useLayoutEffect(() => {
    const readLocation = () => {
      const next = currentHref();
      if (location.hash && new URLSearchParams(location.hash.slice(1)).has('run')) {
        history.replaceState(history.state, '', next);
      }
      if (current.current !== next) changeView(next, next === '/' ? 'back' : 'forward');
    };
    history.scrollRestoration = 'manual';
    readLocation();
    window.addEventListener('popstate', readLocation);
    window.addEventListener('hashchange', readLocation);
    return () => {
      window.removeEventListener('popstate', readLocation);
      window.removeEventListener('hashchange', readLocation);
    };
  }, [changeView]);

  useLayoutEffect(() => {
    const key = auth ?? href;
    const restoring = !auth && workbenchReady && returnPosition.current && focusKey.current === href;
    document.title = auth === 'forbidden' ? t('没有访问权限') + ' · AppFoundry' : auth === 'required' ? t('连接控制台 · AppFoundry') : href === '/' ? t('运行工作台 · AppFoundry')
      : href === newHref ? t('新建运行 · AppFoundry') : t('运行详情 · AppFoundry');
    if (focusKey.current === key && !restoring) return;
    focusKey.current = key;
    const root = main.current;
    if (!auth && href === '/' && returnPosition.current) {
      const position = returnPosition.current;
      if (workbenchReady) {
        returnPosition.current = null;
        const target = position.id ? root?.querySelector<HTMLElement>(`[data-run="${CSS.escape(position.id)}"]`)
          : position.create ? root?.querySelector<HTMLElement>('[data-create]') : null;
        (target ?? root?.querySelector('h1'))?.focus({ preventScroll: true });
        window.scrollTo(0, position.scroll);
      }
      return;
    }
    root?.querySelector<HTMLElement>(auth === 'required' ? '#token' : 'h1')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [href, auth, workbenchReady, locale]);

  useEffect(() => {
    if (href === '/' && listNeedsRefresh && !auth) {
      list.refresh();
      queueMicrotask(() => setListNeedsRefresh(false));
    }
  }, [href, listNeedsRefresh, auth, list]);

  async function connect(access: string) {
    if (connecting.current) return;
    connecting.current = true;
    setAuthPending(true);
    setAuthError(undefined);
    token.current = access;
    try { sessionStorage.setItem(tokenKey, access); } catch { /* session may be unavailable */ }
    try {
      const signal = authority.current.signal;
      if (runId) {
        try {
          const data = await client({ action: 'get', runId }, signal);
          detail.publish({ key: detailKey, data, readAt: Date.now() });
        } catch (error) {
          if (!(error instanceof ControlError) || error.status !== 404) throw error;
          detail.publish({ key: detailKey, error });
        }
      } else {
        const data = await client({ action: 'list' }, signal);
        list.publish({ key: listKey, data, readAt: Date.now() });
      }
      setAuth(undefined);
    } catch (error) {
      if (!(error instanceof ControlError) || ![401, 403].includes(error.status)) {
        setAuthError(error instanceof ControlError ? error.message : '无法连接控制台。');
      }
    } finally {
      setAuthPending(false);
      connecting.current = false;
      requestAnimationFrame(() => main.current?.querySelector<HTMLInputElement>('#token')?.focus());
    }
  }

  async function mutate(input: Mutation) {
    if (pendingWrite.current) return;
    const origin = href;
    const visit = routeVisit.current;
    const controller = new AbortController();
    pendingWrite.current = controller;
    detail.stop();
    setMutation({ href: origin, action: input.action });
    setNotice(undefined);

    let request = input;
    let submissionKey: string | undefined;
    let stored = true;
    try {
      if (input.action === 'start') {
        submissionKey = startKey(input);
        const previous = startRequests.get(submissionKey);
        const pending = previous ?? { ...input, requestId: crypto.randomUUID() };
        // Persist before sending: the server can commit even if the page disappears mid-request.
        startRequests.delete(submissionKey);
        startRequests.set(submissionKey, pending);
        stored = persistPendingStarts(startRequests);
        request = pending;
      }
      const data = await client(request, controller.signal);
      setListNeedsRefresh(true);
      // If the operator left, keep the key with the draft so it can reopen this same run.
      if (routeVisit.current !== visit) return;
      const destination = input.action === 'start' ? runHref(data.id) : origin;
      detail.publish({ key: `run:${session}:${data.id}`, data, readAt: Date.now() });
      if (submissionKey !== undefined) {
        startRequests.delete(submissionKey);
        persistPendingStarts(startRequests);
        setDraft(initialDraft);
        navigate(destination, { replace: true });
      }
      if (input.action === 'answer' || input.action === 'review_requirements') setAnswerDrafts(previous => {
        const next = new Map(previous);
        next.delete(input.runId);
        return next;
      });
      const message = input.action === 'retry' && input.continueRepair
        ? '已追加 1 轮修复，修复后会重新验收。' : mutationFeedback[input.action];
      setNotice({ href: destination, message });
      if (['answer', 'review_requirements', 'review_direction', 'review_prototype', 'retry', 'cancel'].includes(input.action)) {
        requestAnimationFrame(() => {
          if (current.current === destination) main.current?.querySelector('h1')?.focus({ preventScroll: true });
        });
      }
      return data;
    } catch (error) {
      if (routeVisit.current !== visit || (error instanceof ControlError && [401, 403].includes(error.status))) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
      const message = error instanceof Error ? error.message : '操作未得到确认。';
      let followUp;
      if (error instanceof ControlError && error.uncertain) {
        followUp = input.action === 'start'
          ? (stored ? ' 启动结果未知。可以再次提交相同内容，系统会查找这次提交。'
            : ' 启动结果未知。此标签页无法保存恢复记录，请在刷新前重新提交。')
          : ' 操作结果未知。请先查看重新读取的运行状态。';
        if (input.action === 'start') setListNeedsRefresh(true);
      } else if (error instanceof ControlError && error.status === 409) {
        followUp = ' 请在刷新后核对最新状态。';
      }
      setNotice({ href: origin, message, detail: followUp, failure: true });
    } finally {
      pendingWrite.current = null;
      setMutation(undefined);
      if (input.action !== 'start' && current.current === origin && !authority.current.signal.aborted) detail.refresh();
    }
  }

  const listFeedback = <ReadNotice error={list.error} readAt={list.readAt}
    target={href === '/' ? t('运行列表') : t('阶段目录')} reload={list.refresh} />;
  const offline = worker?.online === false && <Notice title={assigned && ['queued', 'running'].includes(detail.data!.status)
    ? t('等待原执行器恢复') : assigned ? t('此运行的执行器离线') : t('执行器离线')} retry={assigned ? detail.refresh : list.refresh}>
    {assigned && t('请在保存此运行工作区的机器上恢复执行器。')}{assigned && ' '}
    {worker.lastSeen ? <>{t("最近心跳 ")}<Time value={worker.lastSeen} />{t("。恢复执行器后可重新读取。")}</> : t('尚未收到心跳。恢复执行器后可重新读取。')}
  </Notice>;

  return <Navigation.Provider value={navigate}>
    <a className="skip-link" href="#main-content">{t("跳到主内容")}</a>
    <header className="chrome">
      <div className="chrome-inner">
        <RouteLink className="wordmark" href="/"><span className="brand-mark" aria-hidden="true" />AppFoundry</RouteLink>
        <span className="surface-name">{t("控制台")}</span>
        <a className="chrome-library-link" href="/design-library.html">{t("设计库")}</a>
        <LanguageSelect />
        <span className="connection" role="status" data-connection={workerLabel === '执行器在线' ? 'online' : workerLabel === '连接状态未确认' ? 'unknown' : 'offline'}>
          <Icon name={workerLabel === '执行器在线' ? 'pulse' : workerLabel === '连接状态未确认' ? 'pending' : 'offline'} />{t(workerLabel)}
        </span>
      </div>
    </header>
    <main id="main-content" className="canvas" tabIndex={-1} ref={main}>
      <div id="operation-feedback" role="status" aria-atomic="true">
        {!auth && href !== newHref && action && <Notice title={actionMessage!} tone={action.failure ? 'danger' : 'success'} announce={false} />}
      </div>
      {!auth && busy === 'another-operation' && <Notice title={t("正在等待另一项操作完成")} tone="neutral" />}
      {auth === 'required' ? <Connect connect={access => void connect(access)} invalid={!!authError} pending={authPending} message={authError && t(authError)} />
        : auth === 'forbidden' ? <section className="panel auth-card narrow"><h1 tabIndex={-1}>{t("没有访问权限")}</h1>{authError && <p>{t(authError)}</p>}
          <div className="actions"><Button type="button" variant="outline" onClick={() => setAuth(undefined)}>{t("重新读取")}</Button></div>
        </section>
          : runId ? <RunDetail key={runId} run={detail.data} snapshot={list.data} hasError={!!detail.error} client={client}
            feedback={<>
              <ReadNotice error={detail.error} readAt={detail.readAt} target="运行详情" reload={detail.refresh} />
              {listFeedback}{offline}
            </>}
            prototypeDrafts={prototypeDrafts} rememberPrototype={(key, value) => setPrototypeDrafts(previous => new Map(previous).set(key, value))}
            draft={answerDrafts.get(runId)}
            remember={value => setAnswerDrafts(previous => new Map(previous).set(runId, value))}
            mutate={mutate} busy={busy} />
            : href === newHref ? <NewRun snapshot={list.data} feedback={<>{listFeedback}{offline}</>} hasError={!!list.error}
              draft={draft} setDraft={setDraft} onStart={input => void mutate(input)} busy={!!busy} starting={busy === 'start'}
              recovering={recoveredDraft !== initialDraft && draft === recoveredDraft}
              failure={action?.failure ? actionMessage : undefined} />
              : <Workbench snapshot={list.data} filters={filters} setFilters={setFilters}
                feedback={<>{listFeedback}{offline}</>} hasError={!!list.error}
                newAction={<Button asChild><RouteLink create href={newHref}><Icon name="add" />{t("新建运行")}</RouteLink></Button>} />}
    </main>
  </Navigation.Provider>;
}
