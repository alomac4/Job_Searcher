import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { InputError } from '../../domain/src/index.js';

export interface SourceSnapshot { path: string; text: string; sha256: string }
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export function sourcePath(value: string): string {
  if (typeof value !== 'string' || value.length > 300 || !/^[a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(value)
    || value.split('/').some(part => !part || part.startsWith('.') || ['node_modules', 'dist'].includes(part))
    || !/\.(?:ts|tsx|js|mjs|cjs|css|md|json)$/.test(value)) throw new InputError('Select explicit non-secret relative source paths; hidden files, generated files and traversal are disabled.');
  return value;
}
// The model never receives filesystem access. It reads only these immutable,
// explicitly selected source snapshots. This is not an OS sandbox for hostile hosts.
export async function snapshotSources(root: string, filenames: string[]): Promise<SourceSnapshot[]> {
  if (!Array.isArray(filenames) || !filenames.length || filenames.length > 16 || new Set(filenames).size !== filenames.length) throw new InputError('Select between one and sixteen distinct source files.');
  const base = await realpath(root); const sources: SourceSnapshot[] = []; let bytes = 0;
  for (const filename of filenames) {
    sourcePath(filename); let current = base;
    for (const part of filename.split('/')) {
      current = path.join(current, part);
      if ((await lstat(current)).isSymbolicLink()) throw new InputError('Symlink/junction sources are disabled.');
    }
    if (await realpath(current) !== current) throw new InputError('Source path changed or resolves through an alias.');
    const file = await open(current, 'r');
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > 65536 || (bytes += before.size) > 262144) throw new InputError('Source snapshot exceeds the 64 KiB/file or 256 KiB/task limit.');
      const buffer = Buffer.alloc(before.size + 1); let length = 0;
      while (length < buffer.length) { const read = await file.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
      const after = await file.stat();
      if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || await realpath(current) !== current || (await lstat(current)).isSymbolicLink()) throw new InputError('Source changed during snapshot; retry the review.');
      const text = buffer.subarray(0, length).toString('utf8');
      if (text.includes('\u0000') || !Buffer.from(text).equals(buffer.subarray(0, length))) throw new InputError('Source must be UTF-8 text.');
      sources.push({ path: filename, text, sha256: digest(text) });
    } finally { await file.close(); }
  }
  return sources;
}
export function validateSnapshots(sources: SourceSnapshot[]): SourceSnapshot[] {
  if (!Array.isArray(sources) || !sources.length || sources.length > 16 || new Set(sources.map(s => s.path)).size !== sources.length) throw new InputError('Invalid source snapshots.');
  let bytes = 0;
  return sources.map(source => {
    sourcePath(source.path);
    if (typeof source.text !== 'string' || Buffer.byteLength(source.text) > 65536 || (bytes += Buffer.byteLength(source.text)) > 262144 || digest(source.text) !== source.sha256) throw new InputError('Invalid source snapshot digest or budget.');
    return { ...source };
  });
}