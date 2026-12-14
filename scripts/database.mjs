import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = path.join(root, '.local');
const statePath = path.join(stateDir, 'database.json');
const container = 'job-monitor-m1-mongo';
const volume = 'job-monitor-m1-mongo-data';
const image = 'mongo:8.0';
function docker(args, options = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 600_000, ...options });
  if (result.status !== 0) throw new Error(`Docker command failed (${args[0]}). Check Docker Desktop and this project's local database; no other container was changed.`);
  return result.stdout.trim();
}
async function protect(target) {
  if (process.platform === 'win32') {
    const account = spawnSync('whoami', [], { encoding: 'utf8' });
    if (account.status !== 0) throw new Error('Cannot determine account for private file permissions');
    const result = spawnSync('icacls', [target, '/inheritance:r', '/grant:r', `${account.stdout.trim()}:(F)`], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error('Cannot restrict local credential file permissions');
  } else await chmod(target, 0o600);
}
const operation = process.argv[2];
try {
  if (!['setup', 'start', 'stop', 'status'].includes(operation)) throw new Error('Usage: database.mjs setup|start|stop|status');
  docker(['info', '--format', '{{.ServerVersion}}']);
  if (operation === 'status') {
    console.log(docker(['ps', '-a', '--filter', `name=^/${container}$`, '--format', '{{.Names}} {{.Status}} {{.Ports}}']));
  } else if (operation === 'stop') {
    const label = docker(['inspect', '--format', '{{index .Config.Labels "job-monitor.owner"}}', container]);
    if (label !== root) throw new Error('Container ownership mismatch; refusing to stop');
    docker(['stop', container]); console.log('Project MongoDB stopped; volume preserved.');
  } else if (operation === 'start') {
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    if (state.root !== root) throw new Error('State belongs to a different directory');
    const label = docker(['inspect', '--format', '{{index .Config.Labels "job-monitor.owner"}}', container]);
    if (label !== root) throw new Error('Container ownership mismatch');
    docker(['start', container]); console.log('Project MongoDB started; use db:status to inspect readiness.');
  } else {
    await mkdir(stateDir, { recursive: true });
    let state;
    try { state = JSON.parse(await readFile(statePath, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!state) {
      try { await readFile(path.join(root, '.env')); throw new Error('Existing .env without managed DB state; refusing to overwrite'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (docker(['ps', '-a', '--filter', `name=^/${container}$`, '--format', '{{.Names}}'])) throw new Error('Container name already exists; refusing to take ownership');
      if (docker(['volume', 'ls', '--filter', `name=^${volume}$`, '--format', '{{.Name}}'])) throw new Error('Database volume already exists without state; refusing to overwrite');
      state = { root, username: 'jobmonitor', password: randomBytes(32).toString('hex'), testPassword: randomBytes(32).toString('hex'), token: randomBytes(32).toString('hex'),
        keyfile: randomBytes(512).toString('base64'), initialized: false, image: null };
      await writeFile(statePath, JSON.stringify(state), { mode: 0o600, flag: 'wx' }); await protect(statePath);
    }
    if (state.root !== root) throw new Error('State belongs to a different directory');
    if (!state.image) {
      docker(['pull', image]);
      state.image = JSON.parse(docker(['image', 'inspect', image]))[0].RepoDigests[0];
      await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
    }
    const existing = docker(['ps', '-a', '--filter', `name=^/${container}$`, '--format', '{{.Names}}']);
    if (!existing) {
      docker(['volume', 'create', '--label', `job-monitor.owner=${root}`, volume]);
      // Prepare the key before starting mongod, without putting secrets on command arguments.
      docker(['run', '--rm', '--network', 'none', '--label', `job-monitor.owner=${root}`, '-v', `${volume}:/data/db`, '-i', '--entrypoint', 'sh', state.image,
        '-c', 'umask 077; cat > /data/db/replica.key; chown mongodb:mongodb /data/db/replica.key; chmod 400 /data/db/replica.key'], { input: state.keyfile });
      docker(['run', '-d', '--name', container, '--label', `job-monitor.owner=${root}`, '--restart', 'no', '--network', 'bridge', '--memory', '1g', '--cpus', '1',
        '-p', '127.0.0.1:27027:27017', '-v', `${volume}:/data/db`, state.image, 'mongod', '--replSet', 'rs0', '--bind_ip_all', '--keyFile', '/data/db/replica.key', '--auth']);
    } else {
      const label = docker(['inspect', '--format', '{{index .Config.Labels "job-monitor.owner"}}', container]);
      if (label !== root) throw new Error('Container ownership mismatch');
      docker(['start', container]);
    }
    if (!state.initialized) {
      // Keep one local-only bootstrap administrator in the owner-restricted state for recovery.
      state.adminPassword ??= randomBytes(32).toString('hex');
      const bootstrap = `const s=${JSON.stringify({ username: state.username, password: state.password, testPassword: state.testPassword, adminPassword: state.adminPassword })};
        try { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}); } catch(e) { if(e.codeName!=='AlreadyInitialized') throw e; }
        let ok=false; for(let i=0;i<120;i++){ if(db.hello().isWritablePrimary){ok=true;break;} sleep(500); } if(!ok) throw Error('No primary');
        const admin=db.getSiblingDB('admin');
        let authenticated=false;
        try { authenticated=admin.auth('bootstrap',s.adminPassword).ok===1; } catch(e) {}
        if(!authenticated) admin.createUser({user:'bootstrap',pwd:s.adminPassword,roles:[{role:'root',db:'admin'}]});
        admin.auth('bootstrap',s.adminPassword);
        if(!admin.getUser(s.username)) admin.createUser({user:s.username,pwd:s.password,roles:[{role:'readWrite',db:'job_monitor'}]});
        if(!admin.getUser('jobmonitor_tests')) admin.createUser({user:'jobmonitor_tests',pwd:s.testPassword,roles:[{role:'dbOwner',db:'job_monitor_tests'}]});
        print('BOOTSTRAP_READY');`;
      await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
      let initialized = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        const result = spawnSync('docker', ['exec', '-i', container, 'mongosh', '--quiet', '--host', '127.0.0.1', 'admin'], { input: bootstrap, encoding: 'utf8', timeout: 90_000 });
        if (result.status === 0 && result.stdout.includes('BOOTSTRAP_READY')) { initialized = true; break; }
        await setTimeout(1000);
      }
      if (!initialized) throw new Error('Bootstrap failed; local state preserved for a safe retry. Inspect container health without printing credential files.');
      state.initialized = true; await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
    }
    const suffix = '@127.0.0.1:27027/?authSource=admin&replicaSet=rs0&directConnection=true';
    const uri = `mongodb://${state.username}:${state.password}${suffix}`;
    const testUri = `mongodb://jobmonitor_tests:${state.testPassword}${suffix}`;
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try { await client.connect(); await client.db('job_monitor').command({ ping: 1 }); } finally { await client.close(); }
    await writeFile(path.join(root, '.env'), `MONGO_URI=${uri}\nTEST_MONGO_URI=${testUri}\nJOB_MONITOR_TOKEN=${state.token}\nPORT=3000\n`, { mode: 0o600 });
    await protect(path.join(root, '.env')); await protect(statePath);
    console.log('MongoDB replica set ready on 127.0.0.1:27027. Owner-restricted .env generated; credentials not printed. Image digest pinned in .local/database.json.');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }