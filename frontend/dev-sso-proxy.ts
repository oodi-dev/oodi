import { request, type IncomingHttpHeaders } from 'node:http';
import type { Plugin } from 'vite';

/** Headers of one connection, not for the next; HTTP/2 refuses them. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function forwarded(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  return Object.fromEntries(
    // HTTP/2's own (`:path`) start with a colon.
    Object.entries(headers).filter(([name]) => !name.startsWith(':') && !HOP_BY_HOP.includes(name)),
  );
}

/**
 * Forwards `/sso/` to the backend, as `server.proxy` would, but logs only the
 * path: the callback's query holds an authorization code, which Vite's proxy
 * writes to the log when the backend is down, and to its debug output.
 */
export function ssoProxy(backend: string): Plugin {
  return {
    name: 'oodi-sso-proxy',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/sso/')) return next();
        const path = url.split('?', 1)[0];
        // Vite's debug output reads it once the reply ends.
        req.url = path;
        const target = new URL(backend);
        const upstream = request(
          {
            host: target.hostname,
            port: target.port,
            method: req.method,
            path: url,
            headers: { ...forwarded(req.headers), host: target.host },
          },
          (answer) => {
            res.writeHead(answer.statusCode ?? 502, forwarded(answer.headers));
            answer.on('error', () => res.destroy());
            answer.pipe(res);
          },
        );
        upstream.on('error', (error: NodeJS.ErrnoException) => {
          // The code alone: a message could name more.
          server.config.logger.error(`sso proxy error: ${path} (${error.code ?? 'failed'})`, { timestamp: true });
          if (res.headersSent) res.destroy();
          else res.writeHead(502, { 'Content-Type': 'text/plain' }).end();
        });
        res.on('close', () => upstream.destroy());
        req.pipe(upstream);
      });
    },
  };
}
