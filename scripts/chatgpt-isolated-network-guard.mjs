// Isolated SDK-test preload. Synthetic fetch mocks may replace fetch, but real sockets are denied.
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
const denied = () => { throw new Error('Network disabled for isolated synthetic SDK tests.'); };
globalThis.fetch = denied;
net.Socket.prototype.connect = denied;
tls.connect = denied;
dgram.createSocket = denied;
syncBuiltinESMExports();
globalThis[Symbol.for('job-monitor-isolated-network-denied')] = true;