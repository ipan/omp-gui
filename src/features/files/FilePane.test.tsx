import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../bridge/client', () => ({ grantFileAccess: vi.fn(), listWorkspaceRoots: vi.fn(), listDirectory: vi.fn(), resolveFile: vi.fn(), getRecentFiles: vi.fn(), getFileMetadata: vi.fn(), openPreview: vi.fn(), readPreviewChunk: vi.fn(), closePreview: vi.fn(), openExternal: vi.fn() }));
import { closePreview, getFileMetadata, getRecentFiles, grantFileAccess, listDirectory, listWorkspaceRoots, openPreview, readPreviewChunk, resolveFile } from '../../bridge/client';
import FilePane from './FilePane';

beforeAll(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
let host: HTMLDivElement;
let root: Root;
const selected = { rootId: 'workspace', relativePath: 'notes.md' };
const rootInfo = { id: 'workspace', path: '/workspace', available: true };
const info = { name: 'notes.md', size: 42, modifiedMs: 1_700_000_000_000 };
const preview = { id: 'preview-1', name: 'notes.md', size: 0, kind: 'text' as const, mime: 'text/plain', modifiedMs: 1_700_000_000_000 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listWorkspaceRoots).mockResolvedValue([rootInfo]);
  vi.mocked(listDirectory).mockResolvedValue([{ file: selected, name: 'notes.md', kind: 'file' }]);
  vi.mocked(resolveFile).mockResolvedValue(selected);
  vi.mocked(getFileMetadata).mockResolvedValue(info);
  vi.mocked(getRecentFiles).mockResolvedValue([{ path: '/workspace/notes.md', latestTime: 1_700_000_000_000, order: 0, operations: ['read'], status: 'available' }]);
  vi.mocked(openPreview).mockResolvedValue(preview);
  vi.mocked(readPreviewChunk).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(closePreview).mockResolvedValue(undefined);
});

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
});

function mount(mode: 'tree' | 'recent' = 'tree', generation = 5, selectedPath: string | null = null, selectionRequest = 0) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = (nextGeneration: number, path: string | null, request: number) => <FilePane generation={nextGeneration} mode={mode} selectedPath={path} selectionRequest={request} onModeChange={() => {}} />;
  act(() => root.render(render(generation, selectedPath, selectionRequest)));
  return { host, rerender: (path: string | null, nextGeneration = generation, request = selectionRequest) => act(() => root.render(render(nextGeneration, path, request))) };
}

async function flush() {
  await act(async () => { await Promise.resolve(); });
}

async function click(button: HTMLElement) {
  await act(async () => { button.click(); await Promise.resolve(); });
}

async function openTreeFile() {
  const { host: tree, rerender } = mount();
  await flush();
  await click(tree.querySelector<HTMLButtonElement>('.directory-row')!);
  return { tree, fileRow: tree.querySelector<HTMLButtonElement>('.file-row')!, rerender };
}

it('loads metadata on single click without opening a preview', async () => {
  const { tree, fileRow } = await openTreeFile();
  await click(fileRow);
  expect(getFileMetadata).toHaveBeenCalledWith(5, selected);
  expect(openPreview).not.toHaveBeenCalled();
  expect(tree.querySelector('.file-metadata')?.textContent).toContain('notes.md');
  expect(tree.querySelector('.file-metadata')?.textContent).toContain('42');
});

it('opens a preview only on double-click and Back restores the expanded tree and selection', async () => {
  const { tree, fileRow } = await openTreeFile();
  await click(fileRow);
  expect(openPreview).not.toHaveBeenCalled();
  await act(async () => { fileRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  expect(openPreview).toHaveBeenCalledWith(5, selected);
  expect(tree.querySelector('[aria-label="File viewer"]')).not.toBeNull();
  const back = [...tree.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back')!;
  await click(back);
  expect(tree.querySelector('[aria-label="Workspace files"]')).not.toBeNull();
  expect(tree.querySelector('li[role="treeitem"][aria-expanded="true"]')).not.toBeNull();
  expect(tree.querySelector('li[aria-selected="true"]')).not.toBeNull();
  expect(listDirectory).toHaveBeenCalledTimes(1);
  const restoredMetadata = tree.querySelector('.file-metadata');
  expect(restoredMetadata).not.toBeNull();
  expect(restoredMetadata!.textContent).toContain('notes.md');
});

it('shows metadata on recent-file single-click and previews only on double-click', async () => {
  const { host: recent } = mount('recent');
  await flush();
  const row = recent.querySelector<HTMLButtonElement>('.recent-row')!;
  await click(row);
  expect(resolveFile).toHaveBeenCalledWith(5, '/workspace/notes.md');
  expect(getFileMetadata).toHaveBeenCalledWith(5, selected);
  expect(openPreview).not.toHaveBeenCalled();
  expect(recent.querySelector('.file-metadata')?.textContent).toContain('42');

  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  expect(openPreview).toHaveBeenCalledWith(5, selected);
});

it('ignores metadata for a previous selection when its request resolves late', async () => {
  const first = { rootId: 'workspace', relativePath: 'first.txt' };
  const second = { rootId: 'workspace', relativePath: 'second.txt' };
  vi.mocked(listDirectory).mockResolvedValue([
    { file: first, name: 'first.txt', kind: 'file' },
    { file: second, name: 'second.txt', kind: 'file' },
  ]);
  let resolveFirst!: (value: typeof info) => void;
  const firstMetadata = new Promise<typeof info>(resolve => { resolveFirst = resolve; });
  vi.mocked(getFileMetadata).mockImplementation((_generation, file) => file.relativePath === 'first.txt'
    ? firstMetadata
    : Promise.resolve({ ...info, name: 'second.txt', size: 84 }));
  const { host: tree } = mount();
  await flush();
  await click(tree.querySelector<HTMLButtonElement>('.directory-row')!);
  const rows = tree.querySelectorAll<HTMLButtonElement>('.file-row');
  act(() => rows[0].click());
  await click(rows[1]);
  const footer = tree.querySelector('.file-metadata');
  expect(footer).not.toBeNull();
  expect(footer!.textContent).toContain('second.txt');
  await act(async () => { resolveFirst({ ...info, name: 'first.txt', size: 12 }); await Promise.resolve(); });
  expect(tree.querySelector('.file-metadata')?.textContent).toContain('second.txt');
});
it('restores metadata when a file is double-clicked before its metadata request completes', async () => {
  let resolveMetadata!: (value: typeof info) => void;
  const metadataRequest = new Promise<typeof info>(resolve => { resolveMetadata = resolve; });
  vi.mocked(getFileMetadata).mockReturnValue(metadataRequest);
  const { tree, fileRow } = await openTreeFile();
  await click(fileRow);
  await act(async () => { fileRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  expect(openPreview).toHaveBeenCalledWith(5, selected);
  await act(async () => { resolveMetadata(info); await Promise.resolve(); });
  const back = [...tree.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back')!;
  await click(back);
  const footer = tree.querySelector('.file-metadata');
  expect(footer).not.toBeNull();
  expect(footer!.textContent).toContain('notes.md');
});

it('restores pending recent-file metadata when preview is opened before it resolves', async () => {
  let resolveMetadata!: (value: typeof info) => void;
  const metadataRequest = new Promise<typeof info>(resolve => { resolveMetadata = resolve; });
  let resolveSecondClick!: (value: typeof selected) => void;
  const secondClickResolution = new Promise<typeof selected>(resolve => { resolveSecondClick = resolve; });
  let resolveDoubleClick!: (value: typeof selected) => void;
  const doubleClickResolution = new Promise<typeof selected>(resolve => { resolveDoubleClick = resolve; });
  let resolveCalls = 0;
  vi.mocked(getFileMetadata).mockReturnValue(metadataRequest);
  vi.mocked(resolveFile).mockImplementation(() => {
    resolveCalls++;
    return resolveCalls === 1 ? Promise.resolve(selected) : resolveCalls === 2 ? secondClickResolution : doubleClickResolution;
  });
  const { host: recent } = mount('recent');
  await flush();
  const row = recent.querySelector<HTMLButtonElement>('.recent-row')!;
  await click(row);
  await click(row);
  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  await act(async () => { resolveDoubleClick(selected); await Promise.resolve(); await Promise.resolve(); });
  expect(openPreview).toHaveBeenCalledWith(5, selected);
  const back = [...recent.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back');
  expect(back).not.toBeNull();
  await act(async () => { resolveSecondClick(selected); await Promise.resolve(); await Promise.resolve(); });
  const stillPreviewing = [...recent.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back');
  expect(stillPreviewing).toBeDefined();
  await act(async () => { resolveMetadata(info); await Promise.resolve(); });
  await click(stillPreviewing!);
  const footer = recent.querySelector('.file-metadata');
  expect(footer).not.toBeNull();
  expect(footer!.textContent).toContain('notes.md');
});

it('keeps access errors visible outside the hidden browser while previewing', async () => {
  const { host: tree, rerender } = mount();
  await flush();
  vi.mocked(resolveFile).mockResolvedValueOnce(selected);
  rerender('/workspace/notes.md');
  await flush();
  expect(openPreview).toHaveBeenCalledWith(5, selected);

  vi.mocked(resolveFile).mockRejectedValueOnce(new Error('Permission denied'));
  rerender('/workspace/blocked.txt');
  await flush();
  const visibleError = [...tree.querySelectorAll('[role="alert"]')].find(error => !error.closest('.file-browser'));
  expect(visibleError).toBeDefined();
  expect(visibleError!.textContent).toContain('Permission denied');

  vi.mocked(grantFileAccess).mockRejectedValue(new Error('Grant denied'));
  const grant = [...tree.querySelectorAll('button')].find(button => button.textContent?.includes('Grant access'))!;
  await click(grant);
  const grantError = [...tree.querySelectorAll('[role="alert"]')].find(error => !error.closest('.file-browser'));
  expect(grantError).toBeDefined();
  expect(grantError!.textContent).toContain('Grant denied');
});

it('ignores metadata responses from a previous generation', async () => {
  let resolveMetadata!: (value: typeof info) => void;
  const metadataRequest = new Promise<typeof info>(resolve => { resolveMetadata = resolve; });
  vi.mocked(getFileMetadata).mockReturnValue(metadataRequest);
  const { tree, fileRow, rerender } = await openTreeFile();
  await click(fileRow);
  rerender(null, 6);
  await flush();
  await act(async () => { resolveMetadata(info); await Promise.resolve(); });
  expect(tree.querySelector('.file-metadata')).toBeNull();
});
it('keeps metadata when the delayed double-click resolution arrives after the metadata request', async () => {
  let resolveMetadata!: (value: typeof info) => void;
  const metadataRequest = new Promise<typeof info>(resolve => { resolveMetadata = resolve; });
  let resolveSecondClick!: (value: typeof selected) => void;
  const secondClickResolution = new Promise<typeof selected>(resolve => { resolveSecondClick = resolve; });
  let resolveDoubleClick!: (value: typeof selected) => void;
  const doubleClickResolution = new Promise<typeof selected>(resolve => { resolveDoubleClick = resolve; });
  let resolveCalls = 0;
  vi.mocked(getFileMetadata).mockReturnValue(metadataRequest);
  vi.mocked(resolveFile).mockImplementation(() => {
    resolveCalls++;
    return resolveCalls === 1 ? Promise.resolve(selected) : resolveCalls === 2 ? secondClickResolution : doubleClickResolution;
  });
  const { host: recent } = mount('recent');
  await flush();
  const row = recent.querySelector<HTMLButtonElement>('.recent-row')!;
  await click(row);
  await click(row);
  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  await act(async () => { resolveSecondClick(selected); await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { resolveMetadata(info); await Promise.resolve(); });
  await act(async () => { resolveDoubleClick(selected); await Promise.resolve(); await Promise.resolve(); });
  const back = [...recent.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back');
  expect(back).toBeDefined();
  await click(back!);
  const footer = recent.querySelector('.file-metadata');
  expect(footer).not.toBeNull();
  expect(footer!.textContent).toContain('notes.md');
});

it('does not reopen preview when Back is pressed before an older click resolution', async () => {
  let resolveMetadata!: (value: typeof info) => void;
  const metadataRequest = new Promise<typeof info>(resolve => { resolveMetadata = resolve; });
  let resolveSecondClick!: (value: typeof selected) => void;
  const secondClickResolution = new Promise<typeof selected>(resolve => { resolveSecondClick = resolve; });
  let resolveDoubleClick!: (value: typeof selected) => void;
  const doubleClickResolution = new Promise<typeof selected>(resolve => { resolveDoubleClick = resolve; });
  let resolveCalls = 0;
  vi.mocked(getFileMetadata).mockReturnValue(metadataRequest);
  vi.mocked(resolveFile).mockImplementation(() => {
    resolveCalls++;
    return resolveCalls === 1 ? Promise.resolve(selected) : resolveCalls === 2 ? secondClickResolution : doubleClickResolution;
  });
  const { host: recent } = mount('recent');
  await flush();
  const row = recent.querySelector<HTMLButtonElement>('.recent-row')!;
  await click(row);
  await click(row);
  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); });
  await act(async () => { resolveDoubleClick(selected); await Promise.resolve(); await Promise.resolve(); });
  const back = [...recent.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back');
  expect(back).toBeDefined();
  await click(back!);

  await act(async () => { resolveSecondClick(selected); await Promise.resolve(); await Promise.resolve(); });
  expect([...recent.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Back')).toBe(false);
  await act(async () => { resolveMetadata(info); await Promise.resolve(); });
  const footer = recent.querySelector('.file-metadata');
  expect(footer).not.toBeNull();
  expect(footer!.textContent).toContain('notes.md');
});
it('opens the same conversation-selected file again after Back', async () => {
  const { host: viewer, rerender } = mount('tree', 5, '/workspace/notes.md', 1);
  await flush();
  expect(openPreview).toHaveBeenCalledTimes(1);
  const back = [...viewer.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back')!;
  await click(back);
  expect([...viewer.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Back')).toBe(false);

  rerender('/workspace/notes.md', 5, 2);
  await flush();
  expect(openPreview).toHaveBeenCalledTimes(2);
  expect([...viewer.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Back')).toBe(true);
});
