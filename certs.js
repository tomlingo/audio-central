// Certificates for the secure (HTTPS) address on the home network.
//
// Phones only allow offline storage on secure addresses, so Audio Central makes its
// own small "home" certificate authority (CA) and uses it to sign a certificate for
// this server's network names. Each phone installs the CA once; after that the
// server's certificate can be renewed at any time without touching the phones.
//
// Everything lives in one folder (data/certs):
//   ca.key, ca.crt        the home CA (the key never leaves this server)
//   server.key, server.crt  the certificate the HTTPS server uses
//   names.json            extra names given to setup, kept for renewals
// Nothing here is exposed to the internet or uses an outside service.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';

const DAY_MS = 24 * 60 * 60 * 1000;
const CA_DAYS = 20 * 365;
// Apple refuses server certificates valid for more than 825 days.
const SERVER_DAYS = 820;
// Renew the server certificate when it has less than this left.
const RENEW_WITHIN_DAYS = 60;

const files = dir => ({
  caKey: path.join(dir, 'ca.key'),
  caCert: path.join(dir, 'ca.crt'),
  key: path.join(dir, 'server.key'),
  cert: path.join(dir, 'server.crt'),
  names: path.join(dir, 'names.json'),
});

// The names phones can reach this server by: its network name, the same name
// with .local (which phones look up on the home network themselves), localhost,
// and its current home-network addresses as a last resort.
export function defaultNames(hostname = os.hostname(), interfaces = os.networkInterfaces()) {
  const host = hostname.toLowerCase().replace(/\.local$/, '');
  const dns = [host, `${host}.local`, 'localhost'];
  const ips = ['127.0.0.1'];
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && isPrivateIp(a.address)) ips.push(a.address);
    }
  }
  return { dns, ips };
}

function isPrivateIp(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function unique(list) {
  return [...new Set(list.map(n => n.toLowerCase()))];
}

// A new RSA key pair (made by Node, which is much faster than doing it in JS).
function newKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKey: forge.pki.privateKeyFromPem(privateKey.export({ type: 'pkcs1', format: 'pem' })),
    publicKey: forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' })),
  };
}

function serialNumber() {
  // Positive, random, 16 bytes.
  const bytes = crypto.randomBytes(16);
  bytes[0] &= 0x7f;
  return bytes.toString('hex');
}

function validity(cert, days, now) {
  cert.validity.notBefore = new Date(now.getTime() - DAY_MS);   // allow for clocks that are a little behind
  cert.validity.notAfter = new Date(now.getTime() + days * DAY_MS);
}

export function createCA(hostname = os.hostname(), now = new Date()) {
  const keys = newKeyPair();
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serialNumber();
  validity(cert, CA_DAYS, now);
  const subject = [
    { name: 'commonName', value: `Audio Central home CA (${hostname})` },
    { name: 'organizationName', value: 'Audio Central' },
  ];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    key: forge.pki.privateKeyToPem(keys.privateKey),
    cert: forge.pki.certificateToPem(cert),
  };
}

export function createServerCert(ca, { dns, ips }, now = new Date()) {
  const caKey = forge.pki.privateKeyFromPem(ca.key);
  const caCert = forge.pki.certificateFromPem(ca.cert);
  const keys = newKeyPair();
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serialNumber();
  validity(cert, SERVER_DAYS, now);
  cert.setSubject([{ name: 'commonName', value: dns[0] }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [...dns.map(value => ({ type: 2, value })), ...ips.map(ip => ({ type: 7, ip }))] },
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier', keyIdentifier: caCert.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return {
    key: forge.pki.privateKeyToPem(keys.privateKey),
    cert: forge.pki.certificateToPem(cert),
  };
}

// What a certificate covers and when it runs out.
export function describeCert(pem) {
  const x = new crypto.X509Certificate(pem);
  const names = (x.subjectAltName ?? '').split(', ').filter(Boolean).map(s => s.replace(/^(DNS|IP Address):/, '').toLowerCase());
  return {
    name: /CN=([^\n]+)/.exec(x.subject)?.[1] ?? '',
    names,
    expires: new Date(x.validTo),
    fingerprint: x.fingerprint256,
  };
}

function writeFile(file, text, secret = false) {
  fs.writeFileSync(`${file}.tmp`, text, secret ? { mode: 0o600 } : undefined);
  fs.renameSync(`${file}.tmp`, file);
}

function readSavedNames(f) {
  try {
    const saved = JSON.parse(fs.readFileSync(f.names, 'utf8'));
    return Array.isArray(saved.extra) ? saved.extra.map(String) : [];
  } catch {
    return [];
  }
}

// Makes sure there is a home CA (setup only) and a server certificate that is
// current and covers every name. Returns what happened, for messages.
//   createCa: make the CA if it's missing (setup). The server itself never does,
//             since every phone would then need the new one installed.
//   extraNames: more names to include (kept for later renewals).
export function ensureCerts(dir, { createCa = false, extraNames, now = new Date(), names = defaultNames() } = {}) {
  const f = files(dir);
  const result = { caCreated: false, renewed: false, reason: '' };
  if (!fs.existsSync(f.caKey) || !fs.existsSync(f.caCert)) {
    if (!createCa) return { ...result, missing: true };
    fs.mkdirSync(dir, { recursive: true });
    const ca = createCA(os.hostname(), now);
    writeFile(f.caKey, ca.key, true);
    writeFile(f.caCert, ca.cert);
    result.caCreated = true;
  }
  if (extraNames) writeFile(f.names, JSON.stringify({ extra: unique(extraNames) }, null, 2));
  const extra = readSavedNames(f);
  const isIp = n => /^\d+\.\d+\.\d+\.\d+$/.test(n);
  const wanted = {
    dns: unique([...names.dns, ...extra.filter(n => !isIp(n))]),
    ips: unique([...names.ips, ...extra.filter(isIp)]),
  };

  let reason = '';
  if (result.caCreated) reason = 'new home CA';
  else if (!fs.existsSync(f.key) || !fs.existsSync(f.cert)) reason = 'no server certificate yet';
  else {
    const current = describeCert(fs.readFileSync(f.cert, 'utf8'));
    const missingNames = [...wanted.dns, ...wanted.ips].filter(n => !current.names.includes(n));
    if (current.expires - now < RENEW_WITHIN_DAYS * DAY_MS) reason = 'it runs out soon';
    else if (missingNames.length) reason = `new name${missingNames.length > 1 ? 's' : ''}: ${missingNames.join(', ')}`;
    else if (!certIssuedBy(fs.readFileSync(f.cert, 'utf8'), fs.readFileSync(f.caCert, 'utf8'))) reason = 'signed by a different CA';
  }
  if (reason) {
    const ca = { key: fs.readFileSync(f.caKey, 'utf8'), cert: fs.readFileSync(f.caCert, 'utf8') };
    const server = createServerCert(ca, wanted, now);
    writeFile(f.key, server.key, true);
    writeFile(f.cert, server.cert);
    result.renewed = true;
    result.reason = reason;
  }
  return result;
}

function certIssuedBy(certPem, caPem) {
  try {
    const cert = new crypto.X509Certificate(certPem);
    const ca = new crypto.X509Certificate(caPem);
    return cert.checkIssued(ca) && cert.verify(ca.publicKey);
  } catch {
    return false;
  }
}

// What the HTTPS server needs, or null when setup hasn't been run.
export function loadCerts(dir) {
  const f = files(dir);
  try {
    return {
      key: fs.readFileSync(f.key),
      cert: fs.readFileSync(f.cert),
      caCert: fs.readFileSync(f.caCert, 'utf8'),
    };
  } catch {
    return null;
  }
}

// The home CA as DER bytes, the form phones install most reliably.
export function caCertDer(caPem) {
  return Buffer.from(new crypto.X509Certificate(caPem).raw);
}
