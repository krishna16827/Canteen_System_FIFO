'use strict';

/**
 * College Canteen — order & token queue system.
 *
 * Zero dependencies. Run with: node server.js
 *
 * Flow:
 *   new order  ->  accept (token assigned)  ->  preparing  ->  ready (FIFO queue)
 *   ->  collected
 *
 * The customer display (/display) listens to Server-Sent Events and always
 * shows the oldest "ready" order as the current call.
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data.json');
const MAX_BODY_BYTES = 64 * 1024;
const ACTIVE_STATUSES = new Set(['new', 'preparing', 'ready']);

const DEFAULT_MENU = [
  { id: 'samosa', name: 'Samosa', price: 15, emoji: '🥟' },
  { id: 'vada-pav', name: 'Vada Pav', price: 20, emoji: '🍔' },
  { id: 'veg-puff', name: 'Veg Puff', price: 20, emoji: '🥐' },
  { id: 'sandwich', name: 'Veg Sandwich', price: 35, emoji: '🥪' },
  { id: 'maggi', name: 'Masala Maggi', price: 30, emoji: '🍜' },
  { id: 'fries', name: 'French Fries', price: 40, emoji: '🍟' },
  { id: 'paneer-roll', name: 'Paneer Roll', price: 55, emoji: '🌯' },
  { id: 'biryani', name: 'Veg Biryani', price: 65, emoji: '🍛' },
  { id: 'chai', name: 'Masala Chai', price: 12, emoji: '🍵' },
  { id: 'coffee', name: 'Filter Coffee', price: 18, emoji: '☕' },
  { id: 'cold-coffee', name: 'Cold Coffee', price: 45, emoji: '🧋' },
  { id: 'soft-drink', name: 'Soft Drink', price: 20, emoji: '🥤' },
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => new HttpError(status, message);

/* ------------------------------------------------------------------ */
/* Data store                                                          */
/* ------------------------------------------------------------------ */

function freshData() {
  return {
    version: 1,
    canteenName: 'College Canteen',
    nextToken: 1,
    menu: DEFAULT_MENU.map((item) => ({ ...item })),
    orders: [],
  };
}

function isStoredOrder(order) {
  return Boolean(
    order &&
      typeof order === 'object' &&
      typeof order.id === 'string' &&
      typeof order.status === 'string' &&
      ['new', 'preparing', 'ready', 'collected', 'cancelled'].includes(order.status) &&
      Array.isArray(order.items) &&
      Number.isFinite(order.total) &&
      Number.isFinite(order.createdAt)
  );
}

function loadData() {
  if (!fs.existsSync(DATA_FILE)) return freshData();

  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const data = freshData();

    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.canteenName === 'string' && parsed.canteenName.trim()) {
        data.canteenName = parsed.canteenName.trim().slice(0, 60);
      }
      if (Number.isSafeInteger(parsed.nextToken) && parsed.nextToken > 0) {
        data.nextToken = parsed.nextToken;
      }
      if (Array.isArray(parsed.menu)) {
        const menu = parsed.menu
          .filter(
            (item) =>
              item &&
              typeof item.id === 'string' &&
              typeof item.name === 'string' &&
              Number.isFinite(Number(item.price))
          )
          .map((item) => ({
            id: item.id,
            name: item.name.slice(0, 40),
            price: Math.max(0, Number(item.price)),
            emoji: typeof item.emoji === 'string' && item.emoji ? Array.from(item.emoji).slice(0, 2).join('') : '🍽',
          }));
        if (menu.length) data.menu = menu;
      }
      if (Array.isArray(parsed.orders)) {
        data.orders = parsed.orders.filter(isStoredOrder).slice(-600);
      }
    }

    // Never hand out a token that is already on an order.
    const highestToken = data.orders.reduce(
      (max, order) => Math.max(max, Number(order.token) || 0),
      0
    );
    data.nextToken = Math.max(data.nextToken, highestToken + 1);

    return data;
  } catch (err) {
    const backup = `${DATA_FILE}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(DATA_FILE, backup);
      console.error(`[data] Could not parse data.json — backup saved to ${path.basename(backup)}`);
    } catch {
      console.error(`[data] Could not read data.json: ${err.message}`);
    }
    return freshData();
  }
}

const db = loadData();

let writeChain = Promise.resolve();
let saveQueued = false;

function persist() {
  if (saveQueued) return;
  saveQueued = true;
  writeChain = writeChain
    .then(async () => {
      saveQueued = false;
      const tmp = `${DATA_FILE}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
      await fsp.rename(tmp, DATA_FILE);
    })
    .catch((err) => {
      console.error(`[data] Save failed: ${err.message}`);
    });
}

function trimOrders() {
  const LIMIT = 400;
  if (db.orders.length <= LIMIT) return;
  const active = db.orders.filter((order) => ACTIVE_STATUSES.has(order.status));
  const closed = db.orders
    .filter((order) => !ACTIVE_STATUSES.has(order.status))
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-LIMIT);
  db.orders = [...active, ...closed].sort((a, b) => a.createdAt - b.createdAt);
}

/* ------------------------------------------------------------------ */
/* State + live updates                                                */
/* ------------------------------------------------------------------ */

function publicState() {
  const active = db.orders.filter((order) => ACTIVE_STATUSES.has(order.status));

  const newOrders = active
    .filter((order) => order.status === 'new')
    .sort((a, b) => a.createdAt - b.createdAt);

  const preparing = active
    .filter((order) => order.status === 'preparing')
    .sort((a, b) => (a.token || 0) - (b.token || 0));

  // FIFO: the order that became ready first is called first.
  const ready = active
    .filter((order) => order.status === 'ready')
    .sort((a, b) => (a.readyAt - b.readyAt) || ((a.token || 0) - (b.token || 0)));

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const collectedToday = db.orders.filter(
    (order) => order.status === 'collected' && (order.collectedAt || 0) >= dayStart.getTime()
  );

  return {
    canteenName: db.canteenName,
    serverTime: Date.now(),
    nextToken: db.nextToken,
    menu: db.menu,
    newOrders,
    preparing,
    ready,
    stats: {
      servedToday: collectedToday.length,
      revenueToday: collectedToday.reduce((sum, order) => sum + (Number(order.total) || 0), 0),
      waiting: newOrders.length + preparing.length,
      readyCount: ready.length,
    },
  };
}

const streamClients = new Set();

function sendEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function openStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  sendEvent(res, 'state', publicState());
  streamClients.add(res);

  const cleanup = () => streamClients.delete(res);
  req.on('close', cleanup);
  req.on('error', cleanup);
}

function broadcast() {
  if (!streamClients.size) return;
  const payload = `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
  for (const res of streamClients) {
    try {
      res.write(payload);
    } catch {
      streamClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of streamClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      streamClients.delete(res);
    }
  }
}, 20000).unref();

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.webmanifest', 'application/manifest+json'],
]);

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(fail(413, 'Request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(fail(400, 'Invalid JSON body.'));
      }
    });

    req.on('error', reject);
  });
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendJson(res, 400, { error: 'Bad path.' });
  }

  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/display' || pathname === '/display/') pathname = '/display.html';
  if (pathname === '/kitchen' || pathname === '/kitchen/') pathname = '/kitchen.html';

  const filePath = path.resolve(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { error: 'Forbidden.' });
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function createOrder(req, res) {
  const body = await readBody(req);
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) throw fail(400, 'Add at least one item to the order.');
  if (rawItems.length > 40) throw fail(400, 'Too many line items.');

  const items = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') throw fail(400, 'Invalid order item.');
    const menuItem = db.menu.find((entry) => entry.id === raw.id);
    if (!menuItem) throw fail(400, 'That item is not on the menu anymore.');

    const qty = Math.trunc(Number(raw.qty ?? 1));
    if (!Number.isFinite(qty) || qty < 1) throw fail(400, 'Quantity must be at least 1.');

    const existing = items.find((entry) => entry.id === menuItem.id);
    if (existing) {
      existing.qty = Math.min(50, existing.qty + qty);
    } else {
      items.push({ id: menuItem.id, name: menuItem.name, price: menuItem.price, qty: Math.min(50, qty) });
    }
  }

  const total = roundMoney(items.reduce((sum, item) => sum + item.price * item.qty, 0));

  // Orders are accepted immediately by default (the counter button says
  // "Accept order"). Pass { accept: false } to create an unaccepted order
  // that waits for POST /api/orders/:id/accept.
  const autoAccept = body.accept !== false;
  const now = Date.now();

  const order = {
    id: crypto.randomUUID(),
    token: autoAccept ? db.nextToken++ : null,
    customer: cleanText(body.customer, 40),
    note: cleanText(body.note, 120),
    items,
    total,
    status: autoAccept ? 'preparing' : 'new',
    createdAt: now,
    acceptedAt: autoAccept ? now : null,
    readyAt: null,
    collectedAt: null,
    cancelledAt: null,
  };

  db.orders.push(order);
  trimOrders();
  persist();
  broadcast();

  sendJson(res, 201, { order });
}

async function orderAction(req, res, id, action) {
  const order = db.orders.find((entry) => entry.id === id);
  if (!order) throw fail(404, 'Order not found.');

  const now = Date.now();

  if (action === 'accept') {
    if (order.status !== 'new') throw fail(409, 'Only new orders can be accepted.');
    order.token = db.nextToken++;
    order.status = 'preparing';
    order.acceptedAt = now;
  } else if (action === 'ready') {
    if (order.status !== 'preparing') throw fail(409, 'Only preparing orders can be marked ready.');
    order.status = 'ready';
    order.readyAt = now;
  } else if (action === 'collected') {
    if (order.status !== 'ready') throw fail(409, 'Only ready orders can be collected.');
    order.status = 'collected';
    order.collectedAt = now;
  } else if (action === 'cancel') {
    if (!ACTIVE_STATUSES.has(order.status)) throw fail(409, 'This order is already closed.');
    order.status = 'cancelled';
    order.cancelledAt = now;
  } else {
    throw fail(400, 'Unknown action.');
  }

  trimOrders();
  persist();
  broadcast();

  sendJson(res, 200, { order });
}

async function addMenuItem(req, res) {
  const body = await readBody(req);
  const name = cleanText(body.name, 40);
  if (!name) throw fail(400, 'Item name is required.');

  const price = roundMoney(Number(body.price));
  if (!Number.isFinite(price) || price < 0 || price > 100000) {
    throw fail(400, 'Enter a valid price.');
  }

  const emoji = Array.from(cleanText(body.emoji, 8)).slice(0, 2).join('') || '🍽';
  const item = {
    id: 'itm-' + crypto.randomBytes(4).toString('hex'),
    name,
    price,
    emoji,
  };

  db.menu.push(item);
  persist();
  broadcast();
  sendJson(res, 201, { item, menu: db.menu });
}

async function removeMenuItem(req, res, id) {
  const index = db.menu.findIndex((entry) => entry.id === id);
  if (index === -1) throw fail(404, 'Menu item not found.');

  db.menu.splice(index, 1);
  persist();
  broadcast();
  sendJson(res, 200, { menu: db.menu });
}

async function resetDay(req, res) {
  const body = await readBody(req);
  if (body.confirm !== true) throw fail(400, 'Send { "confirm": true } to start a new day.');

  db.orders = [];
  db.nextToken = 1;
  persist();
  broadcast();
  sendJson(res, 200, { ok: true, state: publicState() });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, uptime: process.uptime() });
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, publicState());
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    return openStream(req, res);
  }

  if (pathname === '/api/orders' && req.method === 'POST') {
    return createOrder(req, res);
  }

  const actionMatch = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{1,64})\/(accept|ready|collected|cancel)$/);
  if (actionMatch && req.method === 'POST') {
    return orderAction(req, res, actionMatch[1], actionMatch[2]);
  }

  if (pathname === '/api/menu' && req.method === 'POST') {
    return addMenuItem(req, res);
  }

  const menuMatch = pathname.match(/^\/api\/menu\/([A-Za-z0-9-]{1,64})$/);
  if (menuMatch && req.method === 'DELETE') {
    return removeMenuItem(req, res, menuMatch[1]);
  }

  if (pathname === '/api/reset' && req.method === 'POST') {
    return resetDay(req, res);
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || `localhost:${PORT}`}`);
  } catch {
    return sendJson(res, 400, { error: 'Bad request.' });
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url);
  } catch (err) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    if (err instanceof HttpError) {
      return sendJson(res, err.status, { error: err.message });
    }
    console.error('[server]', err);
    sendJson(res, 500, { error: 'Something went wrong on the server.' });
  }
});

function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net && net.family === 'IPv4' && !net.internal) found.push(net.address);
    }
  }
  return [...new Set(found)];
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use. Try: $env:PORT=3100; npm start\n`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  const lines = [
    '',
    '  🍽  College Canteen — order & queue system',
    '',
    `  Counter  →  http://localhost:${PORT}/`,
    `  Display  →  http://localhost:${PORT}/display`,
  ];

  const lan = lanAddresses();
  if (lan.length) {
    lines.push('', '  On the canteen TV / other devices (same Wi-Fi):');
    for (const ip of lan) lines.push(`  Display  →  http://${ip}:${PORT}/display`);
  }

  lines.push('', '  Press Ctrl+C to stop.', '');
  console.log(lines.join('\n'));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
}
