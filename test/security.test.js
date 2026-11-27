// Only Audio Central's own pages may change things; other websites are refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameOriginOnly } from '../security.js';

// Run the check against a pretend request; returns 'allowed' or the refusal status.
function check(method, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method, get: name => lower[name.toLowerCase()] };
  let result = 'allowed?';
  const res = {
    status(code) {
      result = code;
      return { json: () => {} };
    },
  };
  sameOriginOnly(req, res, () => { result = 'allowed'; });
  return result;
}

const HOST = '192.168.1.20:3000';

test('reading is always allowed', () => {
  assert.equal(check('GET', { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' }), 'allowed');
  assert.equal(check('HEAD'), 'allowed');
});

test("changes from Audio Central's own page are allowed", () => {
  assert.equal(check('POST', { 'Sec-Fetch-Site': 'same-origin', Origin: `http://${HOST}`, Host: HOST }), 'allowed');
  assert.equal(check('DELETE', { Origin: `http://${HOST}`, Host: HOST }), 'allowed');
});

test('tools that send no browser headers (curl) are allowed', () => {
  assert.equal(check('POST', { Host: HOST }), 'allowed');
});

test('changes another website asks the browser to send are refused', () => {
  assert.equal(check('POST', { 'Sec-Fetch-Site': 'cross-site', Host: HOST }), 403);
  assert.equal(check('POST', { Origin: 'https://evil.example', Host: HOST }), 403);
  assert.equal(check('PATCH', { Origin: 'https://evil.example', Host: HOST }), 403);
});

test('another program on the same computer (other port) is refused', () => {
  assert.equal(check('POST', { 'Sec-Fetch-Site': 'same-site', Host: HOST }), 403);
  assert.equal(check('POST', { Origin: 'http://192.168.1.20:5173', Host: HOST }), 403);
});

test('an unreadable Origin is refused', () => {
  assert.equal(check('POST', { Origin: 'not a url', Host: HOST }), 403);
});
