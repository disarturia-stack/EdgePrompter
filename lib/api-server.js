'use strict';

const http = require('http');

/**
 * Minimal local HTTP API, bound to 127.0.0.1 only, protected by a bearer token.
 * All mutating actions are delegated to `handlers` supplied by main.js.
 */
function createApiServer(options) {
  const { token, handlers, log = () => {} } = options;
  let server = null;
  let port = 0;

  function authOk(req) {
    const h = req.headers;
    const direct = h['x-ep-token'];
    if (typeof direct === 'string' && direct === token) return true;
    const auth = h['authorization'];
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim() === token;
    }
    return false;
  }

  function send(res, code, body) {
    const data = JSON.stringify(body);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      const LIMIT = 20 * 1024 * 1024;
      req.on('data', (c) => {
        size += c.length;
        if (size > LIMIT) {
          reject(Object.assign(new Error('payload too large'), { statusCode: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch (e) {
          reject(Object.assign(new Error('invalid JSON body'), { statusCode: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method || 'GET';

    if (path === '/ping' && method === 'GET') {
      return send(res, 200, { ok: true, app: 'EdgePrompter' });
    }
    if (!authOk(req)) {
      return send(res, 401, { ok: false, error: 'unauthorized: provide X-EP-Token or Authorization: Bearer <token>' });
    }

    const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJson(req) : {};

    if (path === '/api/status' && method === 'GET') {
      return send(res, 200, handlers.status());
    }
    if (path === '/api/notes' && method === 'GET') {
      return send(res, 200, { ok: true, notes: handlers.listNotes(url.searchParams.get('full') === '1') });
    }
    if (path === '/api/notes' && method === 'POST') {
      const result = handlers.createNote(body);
      if (result && result.error) return send(res, 400, { ok: false, error: result.error });
      return send(res, 201, { ok: true, note: handlers.getNote(result.id) });
    }
    if (path === '/api/show-all' && method === 'POST') {
      handlers.showAll();
      return send(res, 200, { ok: true });
    }
    if (path === '/api/collapse-all' && method === 'POST') {
      handlers.collapseAll();
      return send(res, 200, { ok: true });
    }

    let m = /^\/api\/notes\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === 'GET') {
        const note = handlers.getNote(id);
        if (!note) return send(res, 404, { ok: false, error: 'note not found' });
        return send(res, 200, { ok: true, note });
      }
      if (method === 'PUT' || method === 'PATCH') {
        const result = handlers.updateNote(id, body);
        if (!result) return send(res, 404, { ok: false, error: 'note not found' });
        if (result.error) return send(res, 400, { ok: false, error: result.error });
        return send(res, 200, { ok: true, note: handlers.getNote(id) });
      }
      if (method === 'DELETE') {
        const ok = handlers.deleteNote(id);
        if (!ok) return send(res, 404, { ok: false, error: 'note not found' });
        return send(res, 200, { ok: true });
      }
    }

    m = /^\/api\/notes\/([^/]+)\/(focus|show|hide|expand|collapse|dock)$/.exec(path);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const action = m[2];
      if (!handlers.getNote(id)) return send(res, 404, { ok: false, error: 'note not found' });
      let result;
      if (action === 'focus') {
        result = handlers.focusNote(id, body);
      } else if (action === 'dock') {
        result = handlers.dockNote(id, body.edge);
      } else if (action === 'show' || action === 'expand') {
        result = handlers.showNote(id);
      } else {
        result = handlers.hideNote(id);
      }
      if (result && result.error) return send(res, 400, { ok: false, error: result.error });
      return send(res, 200, { ok: true, ...(result || {}) });
    }

    return send(res, 404, { ok: false, error: 'not found' });
  }

  function handle(req, res) {
    route(req, res).catch((err) => {
      log('[api error]', err && err.stack ? err.stack : err);
      if (!res.headersSent) send(res, err && err.statusCode ? err.statusCode : 500, { ok: false, error: String(err && err.message ? err.message : err) });
      else res.end();
    });
  }

  function listen(preferredPort, attemptsLeft = 20) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer(handle);
      srv.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE' && attemptsLeft > 0) {
          try { srv.close(); } catch (e) { /* ignore */ }
          listen(preferredPort + 1, attemptsLeft - 1).then(resolve, reject);
        } else {
          reject(err);
        }
      });
      srv.listen(preferredPort, '127.0.0.1', () => {
        server = srv;
        port = preferredPort;
        resolve(port);
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) return resolve();
      const s = server;
      server = null;
      port = 0;
      try { s.close(() => resolve()); } catch (e) { resolve(); }
      // force-close keep-alive connections
      try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); } catch (e) { /* ignore */ }
    });
  }

  return {
    listen,
    stop,
    getPort: () => port,
    isRunning: () => !!server,
  };
}

module.exports = { createApiServer };
