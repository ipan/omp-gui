import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('./bridge/client', () => ({ readPreferences: vi.fn(), backendVersion: vi.fn(), writePreferences: vi.fn(), listSessions: vi.fn(), subscribeCatalog: vi.fn(), subscribeSettingsRequests: vi.fn(), selectSession: vi.fn(), sessionOptions: vi.fn(), sessionUsage: vi.fn(), dispatchAction: vi.fn() }));
vi.mock('./features/conversation/ConversationPane', async () => {
  // Vitest hoists mock factories before static imports initialize.
  const { createElement } = await import('react');
  return { default: ({ onReconnect }: { onReconnect: () => void }) => createElement('button', { 'data-reconnect': '', onClick: onReconnect }, 'Reconnect') };
});
vi.mock('./features/files/FilePane', () => ({ default: () => null }));
vi.mock('./features/conversation/DialogHost', () => ({ default: () => null }));
vi.mock('./features/conversation/Modal', () => ({ default: () => null }));
vi.mock('./features/settings/SettingsDialog', async () => {
  // Vitest hoists mock factories before static imports initialize.
  const { createElement } = await import('react');
  return { default: ({ onProfile }: { onProfile: (profile: { name: string; sessionRoot: string | null }) => Promise<void> }) => createElement('button', { 'data-profile-switch': '', onClick: () => void onProfile({ name: 'work', sessionRoot: null }) }, 'Switch profile') };
});
import * as bridge from './bridge/client';
import App from './App';
import type { GuiEnvelope, ProfileSelection, SessionInfo, SessionRef } from './bridge/contract';

beforeAll(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
let host: HTMLDivElement;
let root: Root;
const catalogProfile: ProfileSelection = { name: null, sessionRoot: null };
const catalogSession: SessionInfo = { id: 'authoritative-id', path: '/private/var/folders/work/session.jsonl', cwd: '/workspace', title: 'Fresh session', modifiedMs: 1_700_000_000_000, status: null, additionalDirectories: [], problem: null };
let catalogSessions: SessionInfo[];
let runtimeSession: SessionRef;
let runtimeProfile: ProfileSelection;
let runtimeGeneration: number;
let requestSettings: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  catalogSessions = [catalogSession];
  runtimeSession = { id: 'authoritative-id', path: '/var/folders/work/session.jsonl', cwd: '/workspace' };
  runtimeGeneration = 0;
  runtimeProfile = { name: 'default', sessionRoot: null };
  vi.mocked(bridge.readPreferences).mockResolvedValue({ paneWidths: [248, 720, 360], browserMode: 'tree', profile: catalogProfile, thinkingVisible: false });
  vi.mocked(bridge.backendVersion).mockResolvedValue('18.14.0');
  vi.mocked(bridge.writePreferences).mockResolvedValue(undefined);
  vi.mocked(bridge.listSessions).mockImplementation(async () => catalogSessions);
  vi.mocked(bridge.subscribeCatalog).mockResolvedValue(() => {});
  vi.mocked(bridge.subscribeSettingsRequests).mockImplementation(async receive => { requestSettings = receive; return () => {}; });
  vi.mocked(bridge.sessionOptions).mockResolvedValue({ models: [], thinkingLevels: [], state: {} });
  vi.mocked(bridge.sessionUsage).mockResolvedValue({ sessionId: 'authoritative-id', cost: 0 });
  vi.mocked(bridge.selectSession).mockImplementation(async (_profile, _path, _confirmStop, receive) => {
    const generation = ++runtimeGeneration;
    receive({ generation, sequence: 0, type: 'connection', payload: { phase: 'connecting' } } satisfies GuiEnvelope);
    receive({ generation, sequence: 1, type: 'connection', payload: { phase: 'ready', session: runtimeSession, state: { sessionId: runtimeSession.id, sessionFile: runtimeSession.path, cwd: runtimeSession.cwd }, profile: runtimeProfile } } satisfies GuiEnvelope);
    return { generation, session: runtimeSession };
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
});

async function mountApp() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<App />));
  await act(async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); });
  return host;
}

async function selectCatalogSession(container: HTMLDivElement) {
  const row = container.querySelector<HTMLButtonElement>('.session-row')!;
  await act(async () => { row.click(); for (let index = 0; index < 10; index++) await Promise.resolve(); });
  return container.querySelector<HTMLButtonElement>('.session-row')!;
}

it('selects the catalog row for the authoritative session when macOS paths differ by alias', async () => {
  const container = await mountApp();
  const row = await selectCatalogSession(container);
  expect(row.getAttribute('aria-current')).toBe('page');
  expect(row.classList.contains('is-selected')).toBe(true);
});
it('matches an inherited discovery profile to its effective runtime profile', async () => {
  runtimeProfile = { name: 'work', sessionRoot: null };
  const container = await mountApp();
  const row = await selectCatalogSession(container);
  expect(row.getAttribute('aria-current')).toBe('page');
});


it('prefers an exact path when the effective runtime profile differs', async () => {
  runtimeProfile = { name: 'work', sessionRoot: null };
  runtimeSession = { ...runtimeSession, path: catalogSession.path };
  const container = await mountApp();
  const row = await selectCatalogSession(container);
  expect(row.getAttribute('aria-current')).toBe('page');
});

it('uses an exact path to disambiguate duplicate IDs in one profile', async () => {
  catalogSessions = [catalogSession, { ...catalogSession, path: '/private/var/folders/work/copy.jsonl', title: 'Copied session' }];
  runtimeSession = { ...runtimeSession, path: catalogSession.path };
  const container = await mountApp();
  await selectCatalogSession(container);
  const rows = container.querySelectorAll<HTMLButtonElement>('.session-row');
  expect(rows[0].getAttribute('aria-current')).toBe('page');
  expect(rows[1].getAttribute('aria-current')).toBeNull();
});

it('does not match stale catalog rows while a different profile is loading', async () => {
  const profileA = { name: 'default', sessionRoot: null };
  const profileB = { name: 'work', sessionRoot: null };
  const sessionA = { ...catalogSession, id: 'shared-id', title: 'Profile A', path: '/private/var/folders/work/a.jsonl' };
  const sessionB = { ...catalogSession, id: 'shared-id', title: 'Profile B', path: '/private/var/folders/work/b.jsonl' };
  catalogSessions = [sessionA];
  runtimeProfile = profileA;
  runtimeSession = { id: sessionA.id, path: '/var/folders/work/a.jsonl', cwd: sessionA.cwd };
  vi.mocked(bridge.readPreferences).mockResolvedValue({ paneWidths: [248, 720, 360], browserMode: 'tree', profile: profileA, thinkingVisible: false });
  let workRequests = 0;
  let finishWorkRefresh: ((sessions: SessionInfo[]) => void) | undefined;
  vi.mocked(bridge.listSessions).mockImplementation(async profile => {
    if (profile.name !== profileB.name) return [sessionA];
    workRequests++;
    if (workRequests === 1) return [sessionB];
    return new Promise(resolve => { finishWorkRefresh = resolve; });
  });
  const container = await mountApp();
  await selectCatalogSession(container);
  await act(async () => {
    requestSettings();
    for (let index = 0; index < 10; index++) await Promise.resolve();
  });
  runtimeProfile = profileB;
  runtimeSession = { id: sessionB.id, path: '/var/folders/work/b.jsonl', cwd: sessionB.cwd };
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-profile-switch]')!.click();
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const staleRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(staleRow.textContent).toContain('Profile A');
  expect(staleRow.getAttribute('aria-current')).toBeNull();
  await act(async () => {
    finishWorkRefresh?.([sessionB]);
    for (let index = 0; index < 10; index++) await Promise.resolve();
  });
  const refreshedRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(refreshedRow.textContent).toContain('Profile B');
  expect(refreshedRow.getAttribute('aria-current')).toBe('page');
});

it('preserves the active profile request when reconnecting with other discovery preferences', async () => {
  const profileB = { name: 'work', sessionRoot: null };
  const sessionA = { ...catalogSession, id: 'shared-id', title: 'Profile A', path: '/private/var/folders/work/a.jsonl' };
  const sessionB = { ...catalogSession, id: 'shared-id', title: 'Profile B', path: '/private/var/folders/work/b.jsonl' };
  catalogSessions = [sessionA];
  runtimeSession = { id: sessionA.id, path: '/var/folders/work/a.jsonl', cwd: sessionA.cwd };
  runtimeProfile = { name: 'default', sessionRoot: null };
  let workRequests = 0;
  vi.mocked(bridge.listSessions).mockImplementation(async profile => {
    if (profile.name === profileB.name) {
      workRequests++;
      return workRequests === 1 ? [] : [sessionB];
    }
    return [sessionA];
  });
  const container = await mountApp();
  await selectCatalogSession(container);
  await act(async () => {
    requestSettings();
    for (let index = 0; index < 10; index++) await Promise.resolve();
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-profile-switch]')!.click();
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const workRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(workRow.textContent).toContain('Profile B');
  expect(workRow.getAttribute('aria-current')).toBeNull();
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-reconnect]')!.click();
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const reconnectedRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(reconnectedRow.textContent).toContain('Profile B');
  expect(reconnectedRow.getAttribute('aria-current')).toBeNull();
});

it('uses the failed startup profile when retrying before the first ready event', async () => {
  const profileA = { name: 'default', sessionRoot: null };
  const profileB = { name: 'work', sessionRoot: null };
  const sessionA = { ...catalogSession, id: 'shared-id', title: 'Profile A', path: '/private/var/folders/work/a.jsonl' };
  const sessionB = { ...catalogSession, id: 'shared-id', title: 'Profile B', path: '/private/var/folders/work/b.jsonl' };
  catalogSessions = [sessionA];
  runtimeSession = { id: sessionA.id, path: '/var/folders/work/a.jsonl', cwd: sessionA.cwd };
  runtimeProfile = profileA;
  vi.mocked(bridge.readPreferences).mockResolvedValue({ paneWidths: [248, 720, 360], browserMode: 'tree', profile: profileA, thinkingVisible: false });
  vi.mocked(bridge.listSessions).mockImplementation(async profile => profile.name === profileB.name ? [sessionB] : [sessionA]);
  let failFirstWorkStartup = true;
  vi.mocked(bridge.selectSession).mockImplementation(async (profile, _path, _confirmStop, receive) => {
    const generation = ++runtimeGeneration;
    receive({ generation, sequence: 0, type: 'connection', payload: { phase: 'connecting' } } satisfies GuiEnvelope);
    if (profile.name === profileB.name && failFirstWorkStartup) {
      failFirstWorkStartup = false;
      throw new Error('startup failed');
    }
    receive({ generation, sequence: 1, type: 'connection', payload: { phase: 'ready', session: runtimeSession, state: { sessionId: runtimeSession.id, sessionFile: runtimeSession.path, cwd: runtimeSession.cwd }, profile: runtimeProfile } } satisfies GuiEnvelope);
    return { generation, session: runtimeSession };
  });
  const container = await mountApp();
  await selectCatalogSession(container);
  runtimeSession = { id: sessionB.id, path: '/var/folders/work/b.jsonl', cwd: sessionB.cwd };
  runtimeProfile = profileB;
  await act(async () => {
    requestSettings();
    for (let index = 0; index < 10; index++) await Promise.resolve();
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-profile-switch]')!.click();
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const failedRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(failedRow.textContent).toContain('Profile A');
  expect(failedRow.getAttribute('aria-current')).toBeNull();
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-reconnect]')!.click();
    for (let index = 0; index < 20; index++) await Promise.resolve();
  });
  const retriedRow = container.querySelector<HTMLButtonElement>('.session-row')!;
  expect(retriedRow.textContent).toContain('Profile A');
  expect(retriedRow.getAttribute('aria-current')).toBeNull();
});

it('opens Settings idempotently for repeated native menu requests', async () => {
  const container = await mountApp();
  expect(container.querySelector('[data-profile-switch]')).toBeNull();
  act(() => { requestSettings(); requestSettings(); });
  expect(container.querySelectorAll('[data-profile-switch]')).toHaveLength(1);
});
