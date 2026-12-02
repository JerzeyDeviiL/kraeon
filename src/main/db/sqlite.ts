// node:sqlite is a runtime builtin (Node >= 22.13 flag-free; Electron 35+).
// Loaded via createRequire so Vite/Rollup/vitest never try to resolve the
// specifier statically — they don't know it as a builtin yet.
import { createRequire } from 'node:module';

const req = createRequire(process.cwd() + '/');
const mod = req('node:sqlite') as typeof import('node:sqlite');

export const DatabaseSync: typeof import('node:sqlite').DatabaseSync = mod.DatabaseSync;
export type DB = InstanceType<typeof DatabaseSync>;
