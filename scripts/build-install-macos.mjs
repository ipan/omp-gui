import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installAppBundle } from './install-app.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') throw new Error('Building and installing the macOS app requires macOS');

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} failed with exit code ${code}`)));
  });
}

await run('npm', ['run', 'fetch:omp']);
await run('npm', ['run', 'tauri', '--', 'build', '--bundles', 'app']);
const builtApp = join(root, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'OMP GUI.app');
await access(builtApp);
const installedApp = join(homedir(), 'Applications', 'OMP GUI.app');
await installAppBundle(builtApp, installedApp);
console.log(`Installed app: ${installedApp}`);
