import type { ProfileSelection, SessionInfo, SessionRef } from '../../bridge/contract';
export type SessionSelection = { session: SessionRef & { title?: string }; profile: ProfileSelection };

/** Catalog reads also replace a watcher. Keep their completion order identical
 * to request order so a slower old-profile refresh cannot win after a commit. */
export function createCatalogLoader(listSessions: (profile: ProfileSelection) => Promise<SessionInfo[]>) {
  let settled: Promise<void> = Promise.resolve();
  return (profile: ProfileSelection): Promise<SessionInfo[]> => {
    const result = settled.then(() => listSessions(profile));
    settled = result.then(() => {}, () => {});
    return result;
  };
}

/** list_sessions replaces the backend's one catalog watcher, even for a preview.
 * Restore the committed discovery profile before returning candidate rows or errors,
 * so an unanswered/cancelled switch cannot leave a speculative watcher installed. */
export async function discoverCandidateSessions(
  candidate: ProfileSelection,
  committedProfile: () => ProfileSelection,
  listSessions: (profile: ProfileSelection) => Promise<SessionInfo[]>,
): Promise<SessionInfo[]> {
  try {
    return await listSessions(candidate);
  } finally {
    await listSessions(committedProfile());
  }
}

/** The runtime's generation owns its profile; discovery preferences do not. */
export function resumeSessionRequest(
  connection: { session: SessionRef | null; requestedSession: SessionRef | null; connectionProfile: ProfileSelection | null },
  lastStartup: SessionSelection | null,
): SessionSelection | null {
  const session = connection.session ?? connection.requestedSession;
  if (session && connection.connectionProfile) return { session, profile: connection.connectionProfile };
  return lastStartup;
}
