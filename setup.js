// Audio Central setup: npm run setup
//
// Makes the home certificate authority and the certificate for the secure
// (HTTPS) address, so phones can keep songs for offline listening.
// Safe to run again: the home CA is kept (phones don't need redoing) and the
// server certificate is only remade when it needs to be.
//
//   npm run setup                        set up with this computer's names
//   npm run setup -- --name music.home   also answer to another name (kept for renewals)
//   npm run setup -- --renew             make a new server certificate now

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultNames, describeCert, ensureCerts } from './certs.js';
import fs from 'node:fs';
import { appPaths, moveOldFiles } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Older versions kept their files next to the program; move them first, so the
// certificates land beside the rest.
const PATHS = appPaths();
moveOldFiles(__dirname, PATHS, { log: console.log });
const DATA_DIR = PATHS.dataDir;
const CERT_DIR = path.join(DATA_DIR, 'certs');
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
const PORT = Number(process.env.PORT) || 3000;

const args = process.argv.slice(2);
const extra = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--name' && args[i + 1]) extra.push(args[++i]);
  else if (args[i] === '--renew') fs.rmSync(path.join(CERT_DIR, 'server.crt'), { force: true });
  else {
    console.error(`Unknown option: ${args[i]}\nUse --name <name> to add a name, or --renew to remake the certificate.`);
    process.exit(1);
  }
}

const result = ensureCerts(CERT_DIR, { createCa: true, extraNames: extra.length ? extra : undefined });
const info = describeCert(fs.readFileSync(path.join(CERT_DIR, 'server.crt'), 'utf8'));
const host = defaultNames().dns[1];

console.log('');
console.log(result.caCreated ? 'Made a new home certificate authority.' : 'Kept the existing home certificate authority.');
console.log(result.renewed ? `Made a new server certificate (${result.reason}).` : 'The server certificate is up to date.');
console.log(`It covers: ${info.names.join(', ')}`);
console.log(`It runs out on ${info.expires.toDateString()} (renewed automatically when the server starts).`);
console.log('');
console.log('Next:');
console.log('  1. Start Audio Central (npm start), or restart it if it is running.');
console.log(`  2. On each phone, open  http://${host}:${PORT}/setup  and follow the steps`);
console.log('     to install the home certificate (once per phone).');
console.log(`  3. Then use  https://${host}:${HTTPS_PORT}  on that phone.`);
if (result.caCreated) {
  console.log('');
  console.log(`Keep ${path.join(CERT_DIR, 'ca.key')} private: anyone with it could make`);
  console.log('certificates that your phones trust. It never needs to leave this computer.');
}
console.log(`(Computer name: ${os.hostname()})`);
