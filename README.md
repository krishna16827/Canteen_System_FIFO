# College Canteen — Order & Queue System

A small, self-contained canteen counter app:

- Staff take an order and **accept** it — the customer gets a **token number**.
- The kitchen marks the order **ready** with one button.
- A customer-facing **display screen** shows the number big, calls it in **first-in-first-out** order, and keeps the rest of the ready orders in a queue.

No frameworks, no database server, no npm packages — just Node.js and a JSON file.

---

## Run it

```bash
npm start
```

Then open:

| Screen | URL | Use |
| --- | --- | --- |
| **Counter** (staff) | http://localhost:3000/ | Take and accept orders, mark them ready/collected |
| **Kitchen** | http://localhost:3000/kitchen | Accepted orders with customer names, oldest first; mark ready |
| **Display** (customers) | http://localhost:3000/display | Big token number + FIFO ready queue |

The display is a normal web page, so you can open it on the canteen TV or any phone/laptop on the same Wi-Fi. The server prints the LAN address at startup, for example:

```
Display → http://192.168.1.24:3000/display
```

If port 3000 is busy:

```powershell
$env:PORT=3100; npm start
```

---

## Daily workflow

1. **Take the order** — on the counter page tap menu items, adjust quantities, optionally add the customer's name, then press **Accept order**.
2. **Token appears** — a big number pops up to show the customer, and the order moves to **Preparing**. The same token appears in the *Preparing* strip on the customer display.
3. **Kitchen prepares** — the **Kitchen screen** lists accepted orders oldest-first with the customer name, items and a live wait timer. When the food is packed, press **Mark ready** there (or on the counter).
4. **Queue call** — the number appears on the display under **Now ready**. If several orders are ready, they are called **first in, first out**: the oldest ready order is always shown first and the rest are listed under **Up next**.
5. **Collected** — press **Collected ✓** on the counter when the customer picks it up. The next number in the queue is called automatically.

**New day** (top-right button) clears the board and resets tokens to `#1`. The menu is kept.

---

## Features

- **Live updates** over Server-Sent Events — the display, kitchen and any other open tabs update instantly, no refresh.
- **Kitchen screen** — accepted orders sorted oldest-first, customer names, items, wait timers, and one-tap **Mark ready**. Chimes when a new order arrives.
- **FIFO ready queue** — ordering is by the time each order became ready, then by token.
- **Voice + chime announcement** on the display when a new number is called (toggle with 🔔; the browser may require one click on the page before audio is allowed).
- **Fullscreen** button on the display (or press `F11`) for a TV/kiosk.
- **Menu management** — add or remove items from the **Menu** dialog; prices are validated on the server.
- **Persistence** — everything is stored in `data.json` and survives restarts.
- **Multiple staff tabs** stay in sync; orders are accepted safely with server-side token assignment.
- **Responsive** — counter works on a tablet, display works on a phone.

---

## Project structure

```
server.js            Zero-dependency HTTP + SSE server, JSON storage, API
data.json            Created automatically on first change (orders + menu)
public/
  index.html         Counter / staff page
  kitchen.html       Kitchen preparation screen
  display.html       Customer display page
  staff.js           Counter logic
  kitchen.js         Kitchen logic, wait timers, new-order chime
  display.js         Display logic, FIFO rendering, announcements
  styles.css         Shared styling
  favicon.svg
```

---

## API (used by the pages)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/state` | Full snapshot (menu, new/preparing/ready orders, stats) |
| `GET` | `/api/events` | SSE stream — pushes a `state` event on every change |
| `POST` | `/api/orders` | Create an order `{ customer, items: [{ id, qty }] }` — accepted immediately with a token; send `accept: false` to keep it unaccepted |
| `POST` | `/api/orders/:id/accept` | Assign the next token and move to preparing |
| `POST` | `/api/orders/:id/ready` | Move to the ready queue (FIFO) |
| `POST` | `/api/orders/:id/collected` | Close the order |
| `POST` | `/api/orders/:id/cancel` | Cancel an open order |
| `POST` | `/api/menu` | Add a menu item `{ name, price }` |
| `DELETE` | `/api/menu/:id` | Remove a menu item |
| `POST` | `/api/reset` | Start a new day `{ "confirm": true }` |

Prices are recalculated on the server from the menu, so the browser cannot change the total.

---

## Notes

- Default menu is a typical Indian college canteen — edit it from the **Menu** dialog.
- Use `npm run dev` while editing to restart the server automatically.
- `data.json` is plain JSON; back it up or delete it to start completely fresh.
- Sound announcements use the browser's built-in speech synthesis; available voices depend on the device.
