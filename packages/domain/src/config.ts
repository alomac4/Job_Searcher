export function runtimeConfig(): { uri: string; db: string; token: string; port: number } {
  const uri = process.env.MONGO_URI;
  const token = process.env.JOB_MONITOR_TOKEN;
  if (!uri || !token || token.length < 32) throw new Error('Local configuration missing: run pnpm db:setup; do not fall back to memory or anonymous access');
  const port = Number(process.env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be an integer from 1024 to 65535');
  const db = process.env.MONGO_DB ?? 'job_monitor';
  if (!['job_monitor', 'job_monitor_tests'].includes(db)) throw new Error('Unsupported application database name');
  return { uri, db, token, port };
}