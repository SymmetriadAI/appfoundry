import { createContext, useContext, type ComponentProps, type MouseEvent } from 'react';

export type Navigate = (href: string, from?: { id?: string; create?: boolean; replace?: boolean }) => void;
export const Navigation = createContext<Navigate>(() => {});

export function RouteLink({ href, runId, create, children, ...props }: ComponentProps<'a'> & { runId?: string; create?: boolean }) {
  const navigate = useContext(Navigation);
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (!href || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate(href, { id: runId, create });
  }
  return <a {...props} data-run={runId} data-create={create ? '' : undefined} href={href} onClick={follow}>{children}</a>;
}
