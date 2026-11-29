// The API description (docs/API.md) keeps up with the server: every route in
// server.js is described there, and everything described there exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const docs = fs.readFileSync(path.join(root, 'docs', 'API.md'), 'utf8');

// "GET /api/library", from app.get('/api/library', ...). A wildcard (*file) is
// written <path> in the docs.
const serverRoutes = new Set(
  [...server.matchAll(/^app\.(get|post|patch|put|delete)\('([^']+)'/gm)]
    .map(([, method, route]) => `${method.toUpperCase()} ${route.replace('*file', '<path>')}`),
);
// Song files are served by app.use('/music', ...), described as GET /music/<path>.
if (/^app\.use\('\/music'/m.test(server)) serverRoutes.add('GET /music/<path>');

const documented = new Set(
  [...docs.matchAll(/\b(GET|POST|PATCH|PUT|DELETE) (\/[^\s`?|]+)/g)].map(([, method, route]) => `${method} ${route}`),
);

test('every route in server.js is described in docs/API.md', () => {
  const missing = [...serverRoutes].filter(r => !documented.has(r));
  assert.deepEqual(missing, [], `Describe these in docs/API.md: ${missing.join(', ')}`);
});

test('everything docs/API.md describes exists in server.js', () => {
  const stale = [...documented].filter(r => !serverRoutes.has(r));
  assert.deepEqual(stale, [], `docs/API.md describes routes server.js doesn't have: ${stale.join(', ')}`);
});
