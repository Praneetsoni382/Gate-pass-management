import type { IncomingMessage, ServerResponse } from 'node:http';

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  res.end(
    JSON.stringify({
      ok: true,
      serverNowMs: Date.now(),
      timezone: 'Asia/Kolkata',
      istOffsetMinutes: 330,
    })
  );
}
