// Asterisk REST Interface (ARI) の最小限のクライアント。

import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export class AriError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class Ari extends EventEmitter {
  constructor({ url, user, password, app }, log = console) {
    super();
    this.url = url;
    this.app = app;
    this.auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
    this.log = log;
    this.ws = null;
    this.closed = false;
  }

  async request(method, path, query = {}, body) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) params.set(key, String(value));
    }
    const qs = params.toString();
    const response = await fetch(`${this.url}/ari${path}${qs ? '?' + qs : ''}`, {
      method,
      headers: {
        Authorization: this.auth,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AriError(response.status, `${method} ${path}: ${response.status} ${text}`);
    }
    return text ? JSON.parse(text) : null;
  }

  /** イベントの WebSocket につなぐ。切れたらつなぎ直し続ける。 */
  connect() {
    const wsUrl = `${this.url.replace(/^http/, 'ws')}/ari/events?app=${encodeURIComponent(this.app)}`;
    let delay = 1000;
    const open = () => {
      if (this.closed) return;
      const ws = new WebSocket(wsUrl, { headers: { Authorization: this.auth } });
      this.ws = ws;
      ws.on('open', () => {
        delay = 1000;
        this.log.info(`ari: connected, app ${this.app} registered`);
        this.emit('connected');
      });
      ws.on('message', (data) => {
        let event;
        try {
          event = JSON.parse(data.toString());
        } catch {
          return;
        }
        this.emit(event.type, event);
      });
      ws.on('error', (error) => this.log.warn(`ari: ${error.message}`));
      ws.on('close', () => {
        if (this.closed) return;
        this.log.warn(`ari: disconnected, retrying in ${delay / 1000}s`);
        setTimeout(open, delay);
        delay = Math.min(delay * 2, 30000);
      });
    };
    open();
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}

/** 404 (もう無い) は成功とみなす。後片付け用。 */
export async function ignoreMissing(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof AriError && error.status === 404) return null;
    throw error;
  }
}
