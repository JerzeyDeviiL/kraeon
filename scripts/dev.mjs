// Dev launcher. If ELECTRON_RUN_AS_NODE leaks into the environment (e.g. set
// for a node REPL or another tool), the Electron binary electron-vite spawns
// would run as plain Node and the app would never open — strip it first.
import { spawn } from 'node:child_process';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const bin = process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite';
const args = ['dev', ...process.argv.slice(2)];
const p = spawn(bin, args, {
  stdio: 'inherit',
  env,
  cwd: process.cwd(),
  shell: process.platform === 'win32',
});
p.on('exit', (code) => process.exit(code ?? 0));
p.on('error', (err) => { console.error(err); process.exit(1); });
