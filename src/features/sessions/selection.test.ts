import { describe, expect, it } from 'vitest';
import type { ProfileSelection, SessionInfo } from '../../bridge/contract';
import { createCatalogLoader, discoverCandidateSessions, resumeSessionRequest } from './selection';
import { initialConversation, reduceConversation } from '../conversation/state';
const profileA: ProfileSelection = { name: 'a', sessionRoot: '/sessions-a' };
const profileB: ProfileSelection = { name: 'b', sessionRoot: '/sessions-b' };
const sessionA: SessionInfo = { id: 'a', path: '/sessions-a/a.jsonl', cwd: '/project-a', title: 'A', status: null, modifiedMs: 1, additionalDirectories: [], problem: null };
const sessionB: SessionInfo = { ...sessionA, id: 'b', path: '/sessions-b/b.jsonl', cwd: '/project-b', title: 'B' };
describe('session discovery and resume authority', () => {
  it('restores the committed catalog before a candidate awaits user confirmation', async () => {
    let watched = profileA;
    const catalog = new Map([['a', [sessionA]], ['b', [sessionB]]]);
    const list = async (profile: ProfileSelection) => { watched = profile; return catalog.get(profile.name!) ?? []; };
    const candidates = await discoverCandidateSessions(profileB, () => profileA, list);
    expect(candidates).toEqual([sessionB]);
    // Candidate rows can now be offered in a switch confirmation. Cancelling that
    // dialog must not leave discovery watching B instead of committed A.
    expect(watched).toEqual(profileA);
    catalog.set('a', [sessionA, { ...sessionA, id: 'external', path: '/sessions-a/external.jsonl' }]);
    const externallyChangedProfile = watched.name;
    expect(catalog.get(externallyChangedProfile!)?.map(row => row.id)).toEqual(['a', 'external']);
  });
  it('restores the committed watcher even if candidate discovery fails', async () => {
    let watched = profileA;
    const list = async (profile: ProfileSelection) => { watched = profile; if (profile.name === 'b') throw new Error('candidate root unavailable'); return [sessionA]; };
    await expect(discoverCandidateSessions(profileB, () => profileA, list)).rejects.toThrow('candidate root unavailable');
    expect(watched).toEqual(profileA);
  });
  it('restores the latest committed profile if it changes while discovery is pending', async () => {
    let committed = profileA, watched = profileA;
    let release!: (sessions: SessionInfo[]) => void;
    const pending = new Promise<SessionInfo[]>(resolve => { release = resolve; });
    const list = async (profile: ProfileSelection) => { watched = profile; return profile.name === 'b' ? pending : []; };
    const candidate = discoverCandidateSessions(profileB, () => committed, list);
    committed = { name: 'c', sessionRoot: '/sessions-c' };
    release([sessionB]);
    await candidate;
    expect(watched).toEqual(committed);
  });
  it('does not present candidate sessions if restoring the original watcher fails', async () => {
    const list = async (profile: ProfileSelection) => { if (profile.name === 'a') throw new Error('cannot restore original catalog'); return [sessionB]; };
    await expect(discoverCandidateSessions(profileB, () => profileA, list)).rejects.toThrow('cannot restore original catalog');
  });
  it('resumes active A rather than the last speculative B request after discovery changed', () => {
    let state = reduceConversation(initialConversation(1), { generation: 2, sequence: 1, type: 'connection', payload: { phase: 'ready', session: sessionA, profile: profileA } });
    // Discovery may legitimately commit an empty B catalog without replacing A.
    const discoveryPreferences = { profile: profileB };
    state = reduceConversation(state, { generation: 2, sequence: 2, type: 'disconnected', payload: { error: 'pipe closed' } });
    const request = resumeSessionRequest(state, { session: sessionB, profile: discoveryPreferences.profile });
    expect(request).toEqual({ session: { id: sessionA.id, path: sessionA.path, cwd: sessionA.cwd }, profile: profileA });
  });
  it('can retry a failed startup using its requested profile before ready exists', () => {
    const selection = { session: sessionB, profile: profileB };
    let state = reduceConversation(initialConversation(1), { generation: 2, sequence: 1, type: 'connection', payload: { phase: 'connecting' } }, { selection });
    state = reduceConversation(state, { generation: 2, sequence: 2, type: 'disconnected', payload: { error: 'startup failed' } });
    expect(resumeSessionRequest(state, null)).toEqual(selection);
  });
  it('does not let a slow old-profile refresh replace a newer committed watcher', async () => {
    let watched = profileA, release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const load = createCatalogLoader(async profile => {
      if (profile.name === 'a') await slow;
      watched = profile;
      return profile.name === 'a' ? [sessionA] : [sessionB];
    });
    const oldRefresh = load(profileA), committedRefresh = load(profileB);
    release();
    await Promise.all([oldRefresh, committedRefresh]);
    expect(watched).toEqual(profileB);
  });
  it('keeps the catalog loader usable after a failed profile lookup', async () => {
    const load = createCatalogLoader(async profile => {
      if (profile.name === 'b') throw new Error('unavailable');
      return [sessionA];
    });
    const failed = load(profileB), restored = load(profileA);
    await expect(failed).rejects.toThrow('unavailable');
    await expect(restored).resolves.toEqual([sessionA]);
  });
});
