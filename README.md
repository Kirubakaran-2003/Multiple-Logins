# Multiple Logins

A Chrome-inspired secured web browser with isolated multi-account Tab Groups, live embedded browser containers (for simultaneous multi-number WhatsApp Web logins without cross-logout), real-time web search (All, Images, News, Weather, Calculator, Dictionary, Knowledge Panel), and scrypt-protected login gate.

## Structure
- `Frontend/` — React + Vite UI (`http://127.0.0.1:5173`)
- `Backend/` — Node.js + Express + WebSocket CDP bridge & safe proxy (`http://localhost:3001`)

## Setup & Run

### 1. Backend
```bash
cd Backend
npm install
npm start
```

### 2. Frontend
```bash
cd Frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173` in your browser.
