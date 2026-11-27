import crypto from 'node:crypto';

// Keeps track of open Audio Central pages ("devices") so one can control another.
//
// Each page holds an event stream open (Server-Sent Events). The server pushes the
// device list, playback state of every device, and commands meant for that page.
// Pages send commands and their own state back with ordinary POST requests.
export class DeviceHub {
  constructor() {
    this.devices = new Map(); // id -> { id, name, streams: Set<res>, state }
    this.statesByDevice = new Map();
  }

  list() {
    return [...this.devices.values()].map(d => ({ id: d.id, name: d.name, kind: d.kind }));
  }

  send(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  broadcast(event, data) {
    for (const device of this.devices.values()) {
      for (const res of device.streams) this.send(res, event, data);
    }
  }

  // GET /api/events?id=...&name=...&kind=phone|tablet|computer
  connect(req, res) {
    const id = /^[\w-]{6,64}$/.test(req.query.id ?? '') ? req.query.id : crypto.randomUUID();
    const name = cleanName(req.query.name) || 'Unnamed device';
    const kind = ['phone', 'tablet', 'computer'].includes(req.query.kind) ? req.query.kind : 'computer';

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.flushHeaders();

    let device = this.devices.get(id);
    if (!device) {
      device = { id, name, streams: new Set(), state: null };
      this.devices.set(id, device);
    }
    device.name = name;
    device.kind = kind;
    device.streams.add(res);

    this.send(res, 'hello', { id });
    this.broadcast('devices', this.list());
    for (const other of this.devices.values()) {
      if (other.state) this.send(res, 'state', { id: other.id, state: other.state });
    }

    // Keep the connection from being closed as idle.
    const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      device.streams.delete(res);
      if (!device.streams.size) {
        this.devices.delete(id);
        this.broadcast('devices', this.list());
      }
    });
  }

  // POST /api/devices/:id/command  { action, ...args }
  command(id, command) {
    const device = this.devices.get(id);
    if (!device) return false;
    for (const res of device.streams) this.send(res, 'command', command);
    return true;
  }

  // POST /api/devices/:id/state  { state }
  setState(id, state) {
    const device = this.devices.get(id);
    if (!device) return false;
    device.state = state;
    this.broadcast('state', { id, state });
    return true;
  }

  // POST /api/devices/:id/name  { name }
  rename(id, name) {
    const device = this.devices.get(id);
    const clean = cleanName(name);
    if (!device || !clean) return false;
    device.name = clean;
    this.broadcast('devices', this.list());
    return true;
  }
}

function cleanName(name) {
  return String(name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
}
