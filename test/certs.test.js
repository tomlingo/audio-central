// Certificates for the secure address: what they cover, renewals, and that a
// browser-like client trusting only the home CA accepts the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { caCertDer, defaultNames, describeCert, ensureCerts, loadCerts } from '../certs.js';
import { tempDir } from './helpers.js';

const NAMES = { dns: ['music-pc', 'music-pc.local', 'localhost'], ips: ['127.0.0.1', '192.168.1.20'] };
const DAY = 24 * 60 * 60 * 1000;
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

test('the names: computer name, its .local name, localhost and home-network addresses', () => {
  const names = defaultNames('Music-PC', {
    eth: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }],
    vpn: [{ family: 'IPv4', internal: false, address: '100.64.0.5' }],   // not a home address
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    v6: [{ family: 'IPv6', internal: false, address: 'fe80::1' }],
  });
  assert.deepEqual(names.dns, ['music-pc', 'music-pc.local', 'localhost']);
  assert.deepEqual(names.ips, ['127.0.0.1', '192.168.1.20']);
});

test('setup makes a home CA and a server certificate it signed, covering every name', () => {
  const dir = tempDir();
  const result = ensureCerts(dir, { createCa: true, names: NAMES });
  assert.equal(result.caCreated, true);
  assert.equal(result.renewed, true);

  const ca = new crypto.X509Certificate(read(dir, 'ca.crt'));
  const server = new crypto.X509Certificate(read(dir, 'server.crt'));
  assert.equal(ca.ca, true);
  assert.equal(server.ca, false);
  assert.ok(server.checkIssued(ca) && server.verify(ca.publicKey));
  assert.ok(server.checkHost('music-pc.local'));
  assert.ok(server.checkHost('MUSIC-PC'));
  assert.ok(server.checkIP('192.168.1.20'));
  assert.ok(server.keyUsage.includes('1.3.6.1.5.5.7.3.1'));   // for web servers

  // Apple refuses server certificates valid for more than 825 days.
  const days = (new Date(server.validTo) - new Date(server.validFrom)) / DAY;
  assert.ok(days <= 825, `valid for ${days} days`);
  assert.match(describeCert(read(dir, 'ca.crt')).name, /^Audio Central home CA/);
  assert.deepEqual(caCertDer(read(dir, 'ca.crt')), Buffer.from(ca.raw));
});

test('the server never makes a CA itself (every phone would need it again)', () => {
  const dir = tempDir();
  assert.equal(ensureCerts(dir, { names: NAMES }).missing, true);
  assert.equal(loadCerts(dir), null);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('running again keeps everything when nothing changed', () => {
  const dir = tempDir();
  ensureCerts(dir, { createCa: true, names: NAMES });
  const before = [read(dir, 'ca.crt'), read(dir, 'server.crt')];
  const again = ensureCerts(dir, { createCa: true, names: NAMES });
  assert.equal(again.caCreated, false);
  assert.equal(again.renewed, false);
  assert.deepEqual([read(dir, 'ca.crt'), read(dir, 'server.crt')], before);
});

test('the server certificate is renewed when it runs out soon, keeping the same CA', () => {
  const dir = tempDir();
  ensureCerts(dir, { createCa: true, names: NAMES });
  const ca = read(dir, 'ca.crt');
  const later = new Date(Date.now() + 780 * DAY);   // 40 days before it runs out
  const result = ensureCerts(dir, { names: NAMES, now: later });
  assert.equal(result.renewed, true);
  assert.match(result.reason, /runs out/);
  assert.equal(read(dir, 'ca.crt'), ca);
  assert.ok(describeCert(read(dir, 'server.crt')).expires > new Date(later.getTime() + 700 * DAY));
});

test('a new name (computer renamed, or --name) gets a new certificate', () => {
  const dir = tempDir();
  ensureCerts(dir, { createCa: true, names: NAMES });
  const renamed = ensureCerts(dir, { names: { ...NAMES, dns: ['den-pc', 'den-pc.local', 'localhost'] } });
  assert.match(renamed.reason, /den-pc/);

  const extra = ensureCerts(dir, { names: NAMES, extraNames: ['Music.Home', '192.168.1.99'] });
  assert.equal(extra.renewed, true);
  const names = describeCert(read(dir, 'server.crt')).names;
  assert.ok(names.includes('music.home') && names.includes('192.168.1.99'));
  // Extra names are remembered for later renewals.
  const later = ensureCerts(dir, { names: NAMES, now: new Date(Date.now() + 790 * DAY) });
  assert.equal(later.renewed, true);
  assert.ok(describeCert(read(dir, 'server.crt')).names.includes('music.home'));
});

test('a client that trusts only the home CA connects to the secure address', async () => {
  const dir = tempDir();
  ensureCerts(dir, { createCa: true, names: NAMES });
  const certs = loadCerts(dir);
  const server = https.createServer({ key: certs.key, cert: certs.cert }, (req, res) => res.end('hello'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const get = ca => new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, servername: 'music-pc.local', ca, path: '/' }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
  try {
    assert.equal(await get(certs.caCert), 'hello');
    await assert.rejects(get(undefined));   // without the home CA it isn't trusted
  } finally {
    server.close();
  }
});
