'use strict';

/* ==================================================================
   Customer display — shows the FIFO ready queue and calls orders
   ================================================================== */

const $ = (selector) => document.querySelector(selector);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const ui = {
  canteenName: $('#canteen-name'),
  clock: $('#clock'),
  nowCard: $('#now-card'),
  nowNumber: $('#now-number'),
  nowName: $('#now-name'),
  nowHint: $('#now-hint'),
  servedCount: $('#served-count'),
  readyList: $('#ready-list'),
  queueEmpty: $('#queue-empty'),
  queueCount: $('#queue-count'),
  prepList: $('#prep-list'),
  prepEmpty: $('#prep-empty'),
  prepCount: $('#prep-count'),
  conn: $('#conn'),
  soundBtn: $('#sound-btn'),
  fullscreenBtn: $('#fullscreen-btn'),
};

let state = { ready: [], preparing: [], stats: {} };
let firstRender = true;
let lastFrontToken = null;
let announceTimer = null;

let soundOn = localStorage.getItem('canteen-sound') !== 'off';

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

init();

function init() {
  updateSoundButton();
  tickClock();
  setInterval(tickClock, 1000);

  ui.soundBtn.addEventListener('click', toggleSound);
  ui.fullscreenBtn.addEventListener('click', toggleFullscreen);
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

    state = payload;
    setConnection(true);

    if (payload.canteenName) {
      ui.canteenName.textContent = payload.canteenName;
      document.title = `${payload.canteenName} · Order pickup`;
    }

    render();
    firstRender = false;
  });

  source.onopen = () => setConnection(true);
  source.onerror = () => setConnection(false);
}

function setConnection(isConnected) {
  ui.conn.textContent = isConnected ? 'Live' : 'Reconnecting…';
  ui.conn.classList.toggle('ok', isConnected);
  ui.conn.classList.toggle('bad', !isConnected);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  const ready = Array.isArray(state.ready) ? state.ready : [];
  const preparing = Array.isArray(state.preparing) ? state.preparing : [];
  const front = ready[0] || null;

  if (front) {
    const token = String(front.token);

    if (ui.nowNumber.textContent !== token) {
      ui.nowNumber.textContent = token;
      ui.nowNumber.classList.remove('pop');
      void ui.nowNumber.offsetWidth;
      ui.nowNumber.classList.add('pop');
    }

    ui.nowName.textContent = front.customer || '';
    ui.nowHint.textContent = 'Please collect your order at the counter';
    ui.nowCard.classList.remove('is-empty');

    if (!firstRender && front.token !== lastFrontToken) {
      announce(front.token);
    }
    lastFrontToken = front.token;
  } else {
    ui.nowNumber.textContent = '—';
    ui.nowName.textContent = '';
    ui.nowHint.textContent = 'No orders ready right now — please wait';
    ui.nowCard.classList.add('is-empty');
    lastFrontToken = null;
  }

  // "Up next" — the rest of the FIFO queue.
  const upNext = ready.slice(1);
  ui.queueCount.textContent = upNext.length;
  ui.readyList.replaceChildren();

  upNext.forEach((order, index) => {
    const item = el('li', 'ready-item');
    item.append(el('span', 'ready-num', `#${order.token}`));

    const meta = el('div', 'ready-meta');
    meta.append(el('div', 'ready-name', order.customer || 'Walk-in customer'));
    meta.append(
      el('div', 'ready-sub', index === 0 ? 'Next in line' : `Position ${index + 2} in line`)
    );
    item.append(meta);
    ui.readyList.append(item);
  });

  ui.queueEmpty.hidden = upNext.length > 0;

  // Preparing tokens.
  ui.prepCount.textContent = preparing.length;
  ui.prepList.replaceChildren();

  for (const order of preparing) {
    if (order.token) ui.prepList.append(el('span', 'prep-chip', `#${order.token}`));
  }

  ui.prepEmpty.hidden = preparing.length > 0;

  const served = Number(state.stats?.servedToday) || 0;
  ui.servedCount.textContent = `${served} served today`;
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
/* Sound + announcements                                               */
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
  const notes = [880, 1174.66]; // A5, D6

  notes.forEach((frequency, index) => {
    const at = start + index * 0.19;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.value = frequency;

    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);

    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.65);
  });
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-IN';
    utterance.rate = 0.92;
    utterance.pitch = 1;
    utterance.volume = 1;
    window.speechSynthesis.speak(utterance);
  } catch {
    /* ignore */
  }
}

function announce(token) {
  if (!soundOn) return;

  chime();
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }

  speak(`Order number ${token} is ready.`);

  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    speak(`Order number ${token}, please collect your order.`);
  }, 1900);
}

function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('canteen-sound', soundOn ? 'on' : 'off');
  updateSoundButton();

  if (soundOn) {
    ensureAudio();
    chime();
    speak('Sound enabled.');
  } else {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

function updateSoundButton() {
  ui.soundBtn.textContent = soundOn ? '🔔' : '🔕';
  ui.soundBtn.classList.toggle('muted', !soundOn);
  ui.soundBtn.title = soundOn ? 'Sound on — click to mute' : 'Sound off — click to enable';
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
