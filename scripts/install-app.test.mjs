import { afterEach, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installAppBundle } from './install-app.mjs';

const temporaryRoots = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function makePaths() {
  const root = await mkdtemp(join(tmpdir(), 'omp-gui-install-test-'));
  temporaryRoots.push(root);
  const source = join(root, 'build', 'OMP GUI.app');
  const destination = join(root, 'Applications', 'OMP GUI.app');
  await mkdir(join(source, 'Contents', 'MacOS'), { recursive: true });
  await mkdir(join(destination, 'Contents', 'MacOS'), { recursive: true });
  return { source, destination, applications: join(root, 'Applications') };
}

const copyBundle = (source, destination) => cp(source, destination, { recursive: true });

it('replaces an existing app bundle without retaining stale files', async () => {
  const { source, destination, applications } = await makePaths();
  await writeFile(join(source, 'Contents', 'MacOS', 'omp'), 'new bundle');
  await writeFile(join(destination, 'old-install-marker'), 'old bundle');

  await installAppBundle(source, destination, copyBundle);

  expect(await readFile(join(destination, 'Contents', 'MacOS', 'omp'), 'utf8')).toBe('new bundle');
  await expect(readFile(join(destination, 'old-install-marker'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(applications)).toEqual(['OMP GUI.app']);
});

it('keeps the installed app when staging the new bundle fails', async () => {
  const { source, destination, applications } = await makePaths();
  await writeFile(join(source, 'Contents', 'MacOS', 'omp'), 'new bundle');
  await writeFile(join(destination, 'old-install-marker'), 'old bundle');

  await expect(installAppBundle(source, destination, async () => { throw new Error('copy failed'); })).rejects.toThrow('copy failed');

  expect(await readFile(join(destination, 'old-install-marker'), 'utf8')).toBe('old bundle');
  expect(await readdir(applications)).toEqual(['OMP GUI.app']);
});
