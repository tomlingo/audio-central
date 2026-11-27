// Changes (anything but reading) must come from Audio Central's own pages. Without
// this, a web page on another site could make the browser send requests that need
// no data (start a rip, eject, clear the cache, stop the host...) to this server.
// Browsers say where a request comes from (Sec-Fetch-Site, Origin); tools like curl
// send neither and are allowed.
export function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const site = req.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') {
    return res.status(403).json({ error: 'Requests from other websites are not allowed' });
  }
  const origin = req.get('Origin');
  if (origin && origin !== 'null') {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      // unreadable Origin: treat as foreign
    }
    if (host !== req.get('Host')) {
      return res.status(403).json({ error: 'Requests from other websites are not allowed' });
    }
  }
  next();
}
