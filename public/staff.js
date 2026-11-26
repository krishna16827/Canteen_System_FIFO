'use strict';

/* ==================================================================
   Counter page — take orders, accept them, push "ready"
   ================================================================== */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const money = (value) => {
  const number = Number(value) || 0;
  return '₹' + (Number.isInteger(number) ? number : number.toFixed(2));
};

const ui = {
  menuGrid: $('#menu-grid'),
  cart: $('#cart'),
  cartEmpty: $('#cart-empty'),
  total: $('#total'),
  acceptBtn: $('#accept-btn'),
  customer: $('#customer-input'),
  board: $('#board'),
  overlay: $('#token-overlay'),
  tokenBig: $('#token-big'),
  tokenCustomer: $('#token-customer'),
  tokenProgress: $('#token-progress'),
  tokenDone: $('#token-done'),
  menuBtn: $('#menu-btn'),
  resetBtn: $('#reset-btn'),
  menuDialog: $('#menu-dialog'),
  menuManage: $('#menu-manage'),
  addItemForm: $('#add-item-form'),
  newItemName: $('#new-item-name'),
  newItemPrice: $('#new-item-price'),
  toast: $('#toast'),
  clock: $('#clock'),
  livePill: $('#live-pill'),
  liveText: $('#live-text'),
};

const state = {
  menu: [],
  preparing: [],
  ready: [],
  stats: {},
  cart: new Map(),
};

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

init();

async function init() {
  bindEvents();
  tickClock();
  setInterval(tickClock, 1000);
  setInterval(refreshTimes, 15000);

  try {
    const response = await fetch('/api/state');
    if (response.ok) applyState(await response.json());
  } catch {
    setLive(false);
  }

  connectStream();
}

function bindEvents() {
  ui.menuGrid.addEventListener('click', (event) => {
    const tile = event.target.closest('[data-menu-id]');
    if (!tile) return;
    addToCart(tile.dataset.menuId);
  });

  ui.cart.addEventListener('click', (event) => {
    const button = event.target.closest('[data-cart-action]');
    if (!button) return;
    const { cartAction, id } = button.dataset;
    if (cartAction === 'inc') changeQty(id, 1);
    if (cartAction === 'dec') changeQty(id, -1);
  });

  $('#order-form').addEventListener('submit', placeOrder);
  ui.board.addEventListener('click', onBoardClick);

  ui.tokenDone.addEventListener('click', hideToken);
  ui.overlay.addEventListener('click', (event) => {
    if (event.target === ui.overlay) hideToken();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !ui.overlay.hidden) hideToken();
  });

  ui.menuBtn.addEventListener('click', openMenuDialog);
  ui.menuDialog.addEventListener('click', (event) => {
    const button = event.target.closest('[data-delete-menu]');
    if (button) deleteMenuItem(button.dataset.deleteMenu, button);
  });
  ui.addItemForm.addEventListener('submit', addMenuItem);

  ui.resetBtn.addEventListener('click', resetDay);
}

/* ------------------------------------------------------------------ */
/* Live state                                                          */
/* ------------------------------------------------------------------ */

function connectStream() {
  const source = new EventSource('/api/events');

  source.addEventListener('state', (event) => {
    try {
      applyState(JSON.parse(event.data));
      setLive(true);
    } catch {
      /* ignore malformed event */
    }
  });

  source.onopen = () => setLive(true);
  source.onerror = () => setLive(false);
}

function setLive(isLive) {
  ui.livePill.classList.toggle('offline', !isLive);
  ui.liveText.textContent = isLive ? 'Live' : 'Reconnecting…';
}

function applyState(payload) {
  state.menu = Array.isArray(payload.menu) ? payload.menu : [];
  state.preparing = Array.isArray(payload.preparing) ? payload.preparing : [];
  state.ready = Array.isArray(payload.ready) ? payload.ready : [];
  state.stats = payload.stats || {};

  let cartChanged = false;
  for (const id of [...state.cart.keys()]) {
    if (!state.menu.some((item) => item.id === id)) {
      state.cart.delete(id);
      cartChanged = true;
    }
  }

  renderMenu();
  if (cartChanged) renderCart();
  renderBoard();
}

/* ------------------------------------------------------------------ */
/* Menu + cart                                                         */
/* ------------------------------------------------------------------ */

function renderMenu() {
  ui.menuGrid.replaceChildren();
  for (const item of state.menu) {
    const tile = el('button', 'menu-tile');
    tile.type = 'button';
    tile.dataset.menuId = item.id;
    tile.append(el('span', 'tile-emoji', item.emoji || '🍽'));
    tile.append(el('span', 'tile-name', item.name));
    tile.append(el('span', 'tile-price', money(item.price)));
    ui.menuGrid.append(tile);
  }
}

function addToCart(id) {
  if (!state.menu.some((item) => item.id === id)) return;
  state.cart.set(id, Math.min(50, (state.cart.get(id) || 0) + 1));
  renderCart();
}

function changeQty(id, delta) {
  const next = (state.cart.get(id) || 0) + delta;
  if (next <= 0) state.cart.delete(id);
  else state.cart.set(id, Math.min(50, next));
  renderCart();
}

function renderCart() {
  ui.cart.replaceChildren();
  let total = 0;

  for (const [id, qty] of state.cart) {
    const item = state.menu.find((entry) => entry.id === id);
    if (!item) continue;
    total += item.price * qty;

    const row = el('div', 'cart-row');
    row.append(el('div', 'cart-name', item.name));

    const qtyBox = el('div', 'qty');
    const minus = el('button', 'qty-btn', '−');
    minus.type = 'button';
    minus.dataset.cartAction = 'dec';
    minus.dataset.id = id;
    minus.setAttribute('aria-label', `Remove one ${item.name}`);

    const plus = el('button', 'qty-btn', '+');
    plus.type = 'button';
    plus.dataset.cartAction = 'inc';
    plus.dataset.id = id;
    plus.setAttribute('aria-label', `Add one ${item.name}`);

    qtyBox.append(minus, el('span', 'qty-count', qty), plus);
    row.append(qtyBox, el('div', 'cart-line-total', money(item.price * qty)));
    ui.cart.append(row);
  }

  ui.cartEmpty.hidden = state.cart.size > 0;
  ui.total.textContent = money(total);
  ui.acceptBtn.disabled = state.cart.size === 0;
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

async function placeOrder(event) {
  event.preventDefault();
  if (!state.cart.size) return;

  const items = [...state.cart.entries()].map(([id, qty]) => ({ id, qty }));

  ui.acceptBtn.disabled = true;
  ui.acceptBtn.textContent = 'Accepting…';

  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        customer: ui.customer.value.trim(),
        accept: true,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not accept the order.');

    state.cart.clear();
    ui.customer.value = '';
    renderCart();
    showToken(data.order);
    toast(`Order accepted · token #${data.order.token}`, 'success');
  } catch (error) {
    toast(error.message, 'error');
    renderCart();
  } finally {
    ui.acceptBtn.textContent = 'Accept order';
    ui.acceptBtn.disabled = state.cart.size === 0;
  }
}

function onBoardClick(event) {
  const button = event.target.closest('[data-order-action]');
  if (!button) return;
  runOrderAction(button);
}

async function runOrderAction(button) {
  const { orderAction: action, orderId: id } = button.dataset;
  const card = button.closest('.order-card');
  const buttons = $$('button', card);

  buttons.forEach((node) => (node.disabled = true));

  try {
    const response = await fetch(`/api/orders/${id}/${action}`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Action failed.');

    if (action === 'accept') {
      showToken(data.order);
      toast(`Token #${data.order.token} · now preparing`, 'success');
    } else if (action === 'ready') {
      toast(`Token #${data.order.token} is ready — shown on the display`, 'success');
    } else if (action === 'collected') {
      toast(`Token #${data.order.token} collected`, 'success');
    }
  } catch (error) {
    toast(error.message, 'error');
    buttons.forEach((node) => (node.disabled = false));
  }
}

/* ------------------------------------------------------------------ */
/* Board rendering                                                     */
/* ------------------------------------------------------------------ */

const COLUMNS = [
  { status: 'preparing', orders: () => state.preparing, empty: 'Nothing in the kitchen.' },
  { status: 'ready', orders: () => state.ready, empty: 'No orders ready yet.' },
];

function renderBoard() {
  for (const column of COLUMNS) {
    const cards = $(`[data-cards="${column.status}"]`);
    const count = $(`[data-count="${column.status}"]`);
    if (!cards) continue;

    const orders = column.orders();
    if (count) count.textContent = orders.length;

    cards.replaceChildren();
    if (!orders.length) {
      cards.append(el('div', 'col-empty', column.empty));
      continue;
    }

    for (const order of orders) cards.append(orderCard(order, column.status));
  }
}

function orderCard(order, status) {
  const card = el('article', `order-card status-${status}`);
  card.dataset.orderId = order.id;

  const head = el('div', 'card-head');
  const token = el('div', 'card-token', order.token ? `#${order.token}` : 'NEW');
  if (!order.token) token.classList.add('is-new');

  const meta = el('div', 'card-meta');
  meta.append(el('div', 'card-name', order.customer || 'Walk-in customer'));

  const time = el('div', 'card-time');
  time.dataset.ts = order.createdAt;
  time.textContent = `${timeAgo(order.createdAt)} · ${money(order.total)}`;
  meta.append(time);

  head.append(token, meta);
  card.append(head);

  const items = el('ul', 'card-items');
  for (const item of order.items) {
    items.append(el('li', '', `${item.qty} × ${item.name}`));
  }
  card.append(items);

  if (order.note) card.append(el('p', 'card-note', order.note));

  const actions = el('div', 'card-actions');
  if (status === 'new') {
    actions.append(actionButton('accept', 'Accept', 'btn-primary', order.id));
    actions.append(actionButton('cancel', 'Cancel', 'btn-ghost', order.id));
  } else if (status === 'preparing') {
    actions.append(actionButton('ready', 'Mark ready', 'btn-success', order.id));
    actions.append(actionButton('cancel', 'Cancel', 'btn-ghost', order.id));
  } else if (status === 'ready') {
    actions.append(actionButton('collected', 'Collected ✓', 'btn-primary', order.id));
    actions.append(actionButton('cancel', 'Cancel', 'btn-ghost', order.id));
  }
  card.append(actions);

  return card;
}

function actionButton(action, label, variant, id) {
  const button = el('button', `btn btn-sm ${variant}`, label);
  button.type = 'button';
  button.dataset.orderAction = action;
  button.dataset.orderId = id;
  return button;
}

function refreshTimes() {
  for (const node of $$('.card-time[data-ts]')) {
    const created = Number(node.dataset.ts);
    if (!Number.isFinite(created)) continue;
    const total = node.textContent.split('·').pop().trim();
    node.textContent = `${timeAgo(created)} · ${total}`;
  }
}

function timeAgo(timestamp) {
  const minutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return new Date(timestamp).toLocaleDateString();
}

/* ------------------------------------------------------------------ */
/* Token popup                                                         */
/* ------------------------------------------------------------------ */

let tokenTimer = null;

function showToken(order) {
  ui.tokenBig.textContent = order.token;
  ui.tokenCustomer.textContent = order.customer || '';
  ui.overlay.hidden = false;

  ui.tokenProgress.style.animation = 'none';
  void ui.tokenProgress.offsetWidth;
  ui.tokenProgress.style.animation = 'drain 5s linear forwards';

  clearTimeout(tokenTimer);
  tokenTimer = setTimeout(hideToken, 5000);
}

function hideToken() {
  clearTimeout(tokenTimer);
  ui.overlay.hidden = true;
}

/* ------------------------------------------------------------------ */
/* Menu management                                                     */
/* ------------------------------------------------------------------ */

function openMenuDialog() {
  renderMenuManage();
  if (typeof ui.menuDialog.showModal === 'function') ui.menuDialog.showModal();
  else ui.menuDialog.setAttribute('open', '');
}

function renderMenuManage() {
  ui.menuManage.replaceChildren();

  if (!state.menu.length) {
    ui.menuManage.append(el('p', 'queue-empty', 'The menu is empty. Add your first item below.'));
    return;
  }

  for (const item of state.menu) {
    const row = el('div', 'manage-row');
    row.append(el('span', 'manage-emoji', item.emoji || '🍽'));
    row.append(el('span', 'manage-name', item.name));
    row.append(el('span', 'manage-price', money(item.price)));

    const remove = el('button', 'icon-btn danger', '✕');
    remove.type = 'button';
    remove.dataset.deleteMenu = item.id;
    remove.title = `Remove ${item.name}`;
    remove.setAttribute('aria-label', `Remove ${item.name}`);
    row.append(remove);

    ui.menuManage.append(row);
  }
}

async function addMenuItem(event) {
  event.preventDefault();
  const name = ui.newItemName.value.trim();
  const price = Number(ui.newItemPrice.value);

  if (!name) return toast('Enter an item name.', 'error');
  if (!Number.isFinite(price) || price < 0) return toast('Enter a valid price.', 'error');

  try {
    const response = await fetch('/api/menu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, price }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not add the item.');

    ui.newItemName.value = '';
    ui.newItemPrice.value = '';
    ui.newItemName.focus();
    renderMenuManage();
    toast(`Added ${name}`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function deleteMenuItem(id, button) {
  const item = state.menu.find((entry) => entry.id === id);
  if (!item) return;
  if (!window.confirm(`Remove "${item.name}" from the menu?`)) return;

  button.disabled = true;
  try {
    const response = await fetch(`/api/menu/${id}`, { method: 'DELETE' });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not remove the item.');
    }
    renderMenuManage();
    toast(`Removed ${item.name}`, 'success');
  } catch (error) {
    button.disabled = false;
    toast(error.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* New day + misc                                                      */
/* ------------------------------------------------------------------ */

async function resetDay() {
  const confirmed = window.confirm(
    'Start a new day?\n\nThis clears all current orders and resets token numbers to #1. The menu is kept.'
  );
  if (!confirmed) return;

  try {
    const response = await fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not reset.');

    state.cart.clear();
    renderCart();
    applyState(data.state);
    toast('New day started · tokens reset to #1', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function tickClock() {
  const now = new Date();
  ui.clock.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  ui.clock.title = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}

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
