import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

function copyWithDitto(source, destination) {
  return new Promise((resolve, reject) => {
    const child = spawn('ditto', [source, destination], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`ditto failed with exit code ${code}`)));
  });
}

export async function installAppBundle(sourceApp, destinationApp, copyBundle = copyWithDitto) {
  await access(sourceApp);
  const destinationDirectory = dirname(destinationApp);
  await mkdir(destinationDirectory, { recursive: true });
  const stagingDirectory = await mkdtemp(join(destinationDirectory, '.omp-gui-install-'));
  const stagedApp = join(stagingDirectory, basename(destinationApp));
  const backupApp = join(stagingDirectory, 'previous.app');
  let previousAppMoved = false;
  let preserveStagingDirectory = false;

  try {
    await copyBundle(sourceApp, stagedApp);
    try {
      await rename(destinationApp, backupApp);
      previousAppMoved = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await rename(stagedApp, destinationApp);
    } catch (error) {
      if (previousAppMoved) {
        try {
          await rename(backupApp, destinationApp);
          previousAppMoved = false;
        } catch (restoreError) {
          preserveStagingDirectory = true;
          throw new AggregateError([error, restoreError], `App replacement failed; the previous app remains at ${backupApp}`);
        }
      }
      throw error;
    }
    if (previousAppMoved) await rm(backupApp, { recursive: true, force: true });
    return destinationApp;
  } finally {
    if (!preserveStagingDirectory) await rm(stagingDirectory, { recursive: true, force: true });
  }
}
