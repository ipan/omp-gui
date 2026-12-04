import type { Notice } from './state';

export type RuntimeNoticeGroup = { key: string; notice: Notice; count: number };

/** Coalesce only identical retained events; severity, source, and action URL remain distinct. Latest occurrence sorts first. */
export function groupRuntimeNotices(notices: readonly Notice[]): RuntimeNoticeGroup[] {
  const groups = new Map<string, RuntimeNoticeGroup>();
  for (const notice of notices) {
    const key = JSON.stringify([notice.kind, notice.source ?? null, notice.text, notice.url ?? null]);
    const count = (groups.get(key)?.count ?? 0) + 1;
    groups.delete(key);
    groups.set(key, { key, notice, count });
  }
  return [...groups.values()].reverse();
}
