import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { InputError } from '../../domain/src/index.js';

const MAX_BYTES = 65536;
const MAX_CIPHERTEXT = MAX_BYTES + 4096;
// Original app-side provider, not copied DevKit code. No credential files or fallback key.
export class WindowsCredentialEncryption {
  readonly id = 'job-monitor-windows-dpapi-current-user-v1';
  async isAvailable(): Promise<boolean> {
    if (process.platform !== 'win32') return false;
    try { const probe = 'Job Monitor synthetic DPAPI availability'; return await this.decrypt(await this.encrypt(probe)) === probe; }
    catch { return false; }
  }
  async encrypt(plaintext: string): Promise<Uint8Array> {
    if (typeof plaintext !== 'string') throw new InputError('Credential encryption requires a string.');
    const bytes = Buffer.from(plaintext, 'utf8');
    if (bytes.toString('utf8') !== plaintext) throw new InputError('Credential encryption requires valid Unicode text.');
    return this.transform('Protect', bytes);
  }
  async decrypt(ciphertext: Uint8Array): Promise<string> {
    const bytes = await this.transform('Unprotect', ciphertext);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new InputError('Credential decryption returned invalid text; preserve the existing credential file.'); }
  }
  private transform(operation: 'Protect' | 'Unprotect', value: Uint8Array): Promise<Buffer> {
    if (process.platform !== 'win32' || !process.env.SystemRoot) return Promise.reject(new InputError('Windows CurrentUser DPAPI is unavailable. No plaintext fallback.'));
    const inputLimit = operation === 'Protect' ? MAX_BYTES : MAX_CIPHERTEXT;
    if (!(value instanceof Uint8Array) || !value.length || value.length > inputLimit) return Promise.reject(new InputError('Credential encryption input is empty or exceeds the bounded size limit.'));
    const script = `$ErrorActionPreference='Stop';try { Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $entropy=[Text.Encoding]::UTF8.GetBytes('JobMonitor-SIWC-v1'); $outputBytes=[Security.Cryptography.ProtectedData]::${operation}($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($outputBytes)); exit 0 } catch { exit 1 }`;
    return new Promise((resolve, reject) => {
      const child = spawn(join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { SystemRoot: process.env.SystemRoot!, WINDIR: process.env.SystemRoot! }
      });
      let output = ''; let failed = false; let settled = false;
      const finish = (error?: Error, result?: Buffer) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result!); };
      const fail = () => { failed = true; child.kill(); finish(new InputError('OS credential encryption failed or timed out. Existing credentials must be preserved; no plaintext fallback.')); };
      const timer = setTimeout(fail, 10000);
      child.on('error', fail); child.stdin.on('error', fail); child.stderr.resume();
      child.stdout.on('data', data => { output += data.toString('utf8'); if (output.length > 100000) fail(); });
      child.on('close', code => {
        if (failed || code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(output)) { fail(); return; }
        const decoded = Buffer.from(output, 'base64');
        const outputLimit = operation === 'Protect' ? MAX_CIPHERTEXT : MAX_BYTES;
        if (!decoded.length || decoded.length > outputLimit || decoded.toString('base64') !== output) { fail(); return; }
        finish(undefined, decoded);
      });
      // Payload travels only over private pipes, never command-line arguments, env, files or logs.
      child.stdin.end(Buffer.from(value).toString('base64'));
    });
  }
}