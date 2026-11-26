'use strict';

/* ==================================================================
   Kitchen screen — accepted orders, oldest first, mark ready
   ================================================================== */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const ui = {
  canteenName: $('#canteen-name'),
  clock: $('#clock'),
  livePill: $('#live-pill'),
  liveText: $('#live-text'),
  soundBtn: $('#sound-btn'),
  fullscreenBtn: $('#fullscreen-btn'),
  grid: $('#kitchen-grid'),
  empty: $('#kitchen-empty'),
  prepCount: $('#prep-count'),
  readyList: $('#kitchen-ready-list'),
  readyEmpty: $('#kitchen-ready-empty'),
  readyCount: $('#ready-count'),
  toast: $('#toast'),
};

const state = { preparing: [], ready: [] };
let knownIds = new Set();
let firstRender = true;

let soundOn = localStorage.getItem('kitchen-sound') !== 'off';

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

init();

function init() {
  updateSoundButton();
  tickClock();
  setInterval(tickClock, 1000);
  setInterval(refreshTimers, 1000);

  ui.soundBtn.addEventListener('click', toggleSound);
  ui.fullscreenBtn.addEventListener('click', toggleFullscreen);
  ui.grid.addEventListener('click', onGridClick);
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });

  connect();
}

function connect() {
  const source = new EventSource('/api/events');

  source.addEventListener('state', (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }

    setLive(true);
    if (payload.canteenName) {
      ui.canteenName.textContent = payload.canteenName;
      document.title = `Kitchen · ${payload.canteenName}`;
    }

    applyState(payload);
  });

  source.onopen = () => setLive(true);
  source.onerror = () => setLive(false);
}

function setLive(isLive) {
  ui.livePill.classList.toggle('offline', !isLive);
  ui.liveText.textContent = isLive ? 'Live' : 'Reconnecting…';
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function applyState(payload) {
  state.preparing = (Array.isArray(payload.preparing) ? payload.preparing : [])
    .slice()
    .sort((a, b) => (a.acceptedAt || 0) - (b.acceptedAt || 0));

  state.ready = Array.isArray(payload.ready) ? payload.ready : [];

  const ids = new Set(state.preparing.map((order) => order.id));
  const hasNewOrder = [...ids].some((id) => !knownIds.has(id));

  render();

  if (!firstRender && hasNewOrder && soundOn) chime();

  knownIds = ids;
  firstRender = false;
}

function render() {
  ui.prepCount.textContent = state.preparing.length;
  ui.grid.replaceChildren();

  for (const order of state.preparing) {
    ui.grid.append(orderCard(order));
  }

  ui.empty.hidden = state.preparing.length > 0;

  ui.readyCount.textContent = state.ready.length;
  ui.readyList.replaceChildren();

  for (const order of state.ready) {
    const row = el('div', 'kitchen-ready-item');
    row.append(el('span', 'kitchen-ready-token', `#${order.token}`));
    row.append(el('span', 'kitchen-ready-name', order.customer || 'Walk-in'));
    ui.readyList.append(row);
  }

  ui.readyEmpty.hidden = state.ready.length > 0;
}

function orderCard(order) {
  const card = el('article', 'kitchen-card');
  const acceptedAt = order.acceptedAt || order.createdAt || Date.now();
  card.dataset.accepted = acceptedAt;
  card.dataset.orderId = order.id;

  const head = el('div', 'kitchen-card-head');
  head.append(el('span', 'kitchen-token', `#${order.token}`));

  const wait = el('span', 'kitchen-wait', formatWait(Date.now() - acceptedAt));
  wait.dataset.timer = '';
  head.append(wait);
  card.append(head);

  card.append(el('h3', 'kitchen-name', order.customer || 'Walk-in customer'));

  const items = el('ul', 'kitchen-items');
  for (const item of order.items) {
    const line = el('li');
    line.append(el('span', 'qty', `${item.qty}×`));
    line.append(document.createTextNode(` ${item.name}`));
    items.append(line);
  }
  card.append(items);

  if (order.note) card.append(el('p', 'kitchen-note', order.note));

  const button = el('button', 'btn btn-success kitchen-done', 'Mark ready ✓');
  button.type = 'button';
  button.dataset.readyId = order.id;
  card.append(button);

  if (Date.now() - acceptedAt > 10 * 60 * 1000) card.classList.add('is-late');

  return card;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

function onGridClick(event) {
  const button = event.target.closest('[data-ready-id]');
  if (!button) return;
  markReady(button);
}

async function markReady(button) {
  const id = button.dataset.readyId;
  button.disabled = true;
  button.textContent = 'Marking…';

  try {
    const response = await fetch(`/api/orders/${id}/ready`, { method: 'POST' });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not mark the order ready.');
    }
    // The SSE update removes the card and refreshes the ready list.
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Mark ready ✓';
    toast(error.message, 'error');
  }
}

function refreshTimers() {
  const now = Date.now();

  for (const card of $$('.kitchen-card')) {
    const acceptedAt = Number(card.dataset.accepted);
    const timer = card.querySelector('[data-timer]');
    if (!Number.isFinite(acceptedAt) || !timer) continue;

    const waited = now - acceptedAt;
    timer.textContent = formatWait(waited);
    card.classList.toggle('is-late', waited > 10 * 60 * 1000);
  }
}

function formatWait(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/* ------------------------------------------------------------------ */
/* Clock                                                               */
/* ------------------------------------------------------------------ */

function tickClock() {
  const now = new Date();
  ui.clock.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  ui.clock.title = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}

/* ------------------------------------------------------------------ */
/* Sound                                                               */
/* ------------------------------------------------------------------ */

let audioContext = null;

function ensureAudio() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioContext) audioContext = new Ctor();
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    return audioContext;
  } catch {
    return null;
  }
}

function chime() {
  const ctx = ensureAudio();
  if (!ctx) return;

  const start = ctx.currentTime;

  [784, 1046.5].forEach((frequency, index) => {
    const at = start + index * 0.16;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.value = frequency;

    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.16, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);

    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.55);
  });
}

function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('kitchen-sound', soundOn ? 'on' : 'off');
  updateSoundButton();

  if (soundOn) {
    ensureAudio();
    chime();
  }
}

function updateSoundButton() {
  ui.soundBtn.textContent = soundOn ? '🔔' : '🔕';
  ui.soundBtn.classList.toggle('muted', !soundOn);
  ui.soundBtn.title = soundOn ? 'New-order sound on — click to mute' : 'Sound off — click to enable';
  ui.soundBtn.setAttribute('aria-pressed', String(soundOn));
}

/* ------------------------------------------------------------------ */
/* Fullscreen                                                          */
/* ------------------------------------------------------------------ */

function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

let toastTimer = null;

function toast(message, tone = 'info') {
  ui.toast.textContent = message;
  ui.toast.className = `toast show ${tone}`;
  ui.toast.hidden = false;

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    ui.toast.classList.remove('show');
    setTimeout(() => {
      if (!ui.toast.classList.contains('show')) ui.toast.hidden = true;
    }, 220);
  }, 2800);
}
