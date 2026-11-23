import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';
import { createApiApp } from '../server/recoveryService.js';

let cachedApp: Express | null = null;
let cachedInitError: Error | null = null;

function getApiApp(): Express {
  if (cachedApp) return cachedApp;
  if (cachedInitError) throw cachedInitError;
  try {
    cachedApp = createApiApp();
    return cachedApp;
  } catch (err) {
    cachedInitError = err instanceof Error ? err : new Error(String(err));
    throw cachedInitError;
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const requestId = crypto.randomUUID();

  try {
    const app = getApiApp();
    await new Promise<void>((resolve, reject) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      res.once('error', reject);
      try {
        app(req as never, res as never, (err?: unknown) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      } catch (invokeErr) {
        reject(invokeErr);
      }
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      '[VercelAPI]',
      JSON.stringify({
        requestId,
        url: req.url || '',
        method: req.method || '',
        error: detail.slice(0, 300),
      })
    );
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          ok: false,
          code: 'SERVER_INVOCATION_ERROR',
          message: 'API service encountered an unexpected error. Please check server logs.',
          error: 'API service encountered an unexpected error. Please check server logs.',
          requestId,
        })
      );
    }
  }
}
