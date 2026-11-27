// Open pages ("devices"): joining, names and kinds, commands, state, leaving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DeviceHub } from '../devices.js';

// A pretend page: its request (which can be closed) and the events it received.
function page(hub, query) {
  const req = new EventEmitter();
  req.query = query;
  const events = [];
  const res = {
    writeHead() {},
    flushHeaders() {},
    write(text) {
      const m = /^event: (\S+)\ndata: (.*)\n\n$/s.exec(text);
      if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
    },
  };
  hub.connect(req, res);
  return { events, leave: () => req.emit('close'), last: name => events.filter(e => e.event === name).at(-1)?.data };
}

test('pages that join are listed with a name and kind, and others are told', () => {
  const hub = new DeviceHub();
  const a = page(hub, { id: 'device-aaaa', name: 'Kitchen tablet', kind: 'tablet' });
  const b = page(hub, { id: 'device-bbbb', name: 'x'.repeat(60), kind: 'toaster' });
  assert.equal(a.events[0].event, 'hello');
  assert.deepEqual(a.last('devices').map(d => d.id), ['device-aaaa', 'device-bbbb']);
  const second = hub.list().find(d => d.id === 'device-bbbb');
  assert.equal(second.name.length, 40);      // names are kept short
  assert.equal(second.kind, 'computer');     // unknown kinds become "computer"
  a.leave();
  b.leave();
});

test('commands reach only the chosen page; unknown pages say so', () => {
  const hub = new DeviceHub();
  const a = page(hub, { id: 'device-aaaa', name: 'A' });
  const b = page(hub, { id: 'device-bbbb', name: 'B' });
  assert.equal(hub.command('device-bbbb', { action: 'pause' }), true);
  assert.deepEqual(b.last('command'), { action: 'pause' });
  assert.equal(a.last('command'), undefined);
  assert.equal(hub.command('device-zzzz', { action: 'pause' }), false);
  a.leave();
  b.leave();
});

test('playback state and new names are shared with every page', () => {
  const hub = new DeviceHub();
  const a = page(hub, { id: 'device-aaaa', name: 'A' });
  const b = page(hub, { id: 'device-bbbb', name: 'B' });
  hub.setState('device-aaaa', { playing: true });
  assert.deepEqual(b.last('state'), { id: 'device-aaaa', state: { playing: true } });
  assert.equal(hub.rename('device-aaaa', '  Living room  '), true);
  assert.equal(b.last('devices').find(d => d.id === 'device-aaaa').name, 'Living room');
  assert.equal(hub.rename('device-aaaa', '   '), false);   // a blank name is refused
  a.leave();
  b.leave();
});

test('a page that leaves is removed, and the others are told', () => {
  const hub = new DeviceHub();
  const a = page(hub, { id: 'device-aaaa', name: 'A' });
  const b = page(hub, { id: 'device-bbbb', name: 'B' });
  a.leave();
  assert.deepEqual(b.last('devices').map(d => d.id), ['device-bbbb']);
  b.leave();
  assert.deepEqual(hub.list(), []);
});
