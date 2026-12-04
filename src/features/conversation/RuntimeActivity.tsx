import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { openUrl } from '../../bridge/client';
import type { RuntimeNoticeGroup } from './runtimeNotices';

const receivedTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default function RuntimeActivity({ groups, onError }: { groups: readonly RuntimeNoticeGroup[]; onError: (error: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  let events = 0, warnings = 0;
  for (const group of groups) { events += group.count; if (group.notice.kind === 'warning') warnings += group.count; }
  const close = useCallback((restoreFocus: boolean) => { setOpen(false); if (restoreFocus) trigger.current?.focus(); }, []);
  useLayoutEffect(() => { if (open) panel.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('.app > .modal-backdrop [aria-modal="true"]')) { event.preventDefault(); close(true); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open, close]);
  return <>
    <button ref={trigger} type="button" className="runtime-activity-trigger" aria-expanded={open} aria-controls={id} disabled={!events} onClick={() => setOpen(value => !value)}>Runtime activity · {events}{warnings > 0 && <span className="runtime-warning-count">{warnings} {warnings === 1 ? 'warning' : 'warnings'}</span>}</button>
    {open && <section ref={panel} id={id} className="runtime-drawer" role="region" aria-label="Runtime activity log" tabIndex={-1}>
      <header><strong>Runtime activity</strong><button type="button" aria-label="Close runtime activity" onClick={() => close(true)}>×</button></header>
      <p className="runtime-log-help">Latest {events} retained events for this session. Repeated entries are grouped. Times show local receipt.</p>
      <ol className="runtime-log">{groups.map(({ key, notice, count }) => {
        const received = typeof notice.receivedAt === 'number' ? new Date(notice.receivedAt) : null;
        const validTime = received !== null && Number.isFinite(received.getTime());
        return <li key={key}><details className={`runtime-entry runtime-entry-${notice.kind}`}>
          <summary><span className="runtime-level">{notice.kind}</span><span className="runtime-entry-title">{notice.source || notice.text.split('\n', 1)[0] || 'Runtime event'}</span>{count > 1 && <span className="runtime-repeat" aria-label={`${count} occurrences`}>×{count}</span>}{validTime && <time dateTime={received.toISOString()} title={`Received ${received.toLocaleString()}`}>{receivedTime.format(received)}</time>}</summary>
          <pre>{notice.text}</pre>{notice.url && <button type="button" onClick={() => void openUrl(notice.url!).catch(onError)}>Open requested link ↗</button>}
        </details></li>;
      })}</ol>
    </section>}
  </>;
}
