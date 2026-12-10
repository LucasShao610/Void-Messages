# Void Messages
Hosted with Render
Visit https://void-messages.onrender.com

Send a thought into the void. Everyone on the site sees it.

A minimalist, real-time message board: a black screen where anonymous messages
from every visitor fade in, drift, and disappear.

## Run it locally

Requires Node.js 22+. There are no dependencies to install.

```
npm start
```

Then open http://localhost:3000. Open it in two windows to see messages
appear in both.

## How it works

- `server.js`: a plain Node HTTP server.
  - `POST /send`: accepts `{ "text": "..." }`, cleans it, and broadcasts it.
  - `GET /stream`: a Server-Sent Events stream that pushes every message,
    the last few messages to new visitors, and the live visitor count.
- `wordfilter.js`: the profanity filter. Swear words are starred out
  ("f***"); messages with hateful slurs are refused. It sees through
  capitals, accents, fancy and look-alike letters, leetspeak, stretched
  letters, spaced-out letters and words split in two.
  Edit the `WORDS` list to change what's caught, and `ALLOWED` to let an
  innocent word through.
- `public/`: the page (`index.html`, `style.css`, `app.js`).

Messages are kept in memory only (the last 20), so nothing is stored on disk
and a restart clears the void.

For why it's built this way (Node with no dependencies, Server-Sent Events,
no database, no front-end framework, Render), see
[docs/STACK.md](docs/STACK.md).

## Settings

These are constants at the top of `server.js`:

| Setting          | Default | Meaning                                  |
| ---------------- | ------- | ---------------------------------------- |
| `MAX_LENGTH`     | 280     | Max characters per message               |
| `RATE_LIMIT_MS`  | 3000    | Minimum time between messages per IP     |
| `GLOBAL_MAX_PER_SEC` | 20  | Site-wide cap on messages per second     |
| `HISTORY_SIZE`   | 20      | Recent messages kept for new visitors    |
| `HISTORY_MAX_AGE_MS` | 30 min | Older messages aren't replayed        |
| `MAX_CLIENTS` / `MAX_CLIENTS_PER_IP` | 1000 / 20 | Open connections allowed |

Environment variables:

- `PORT`: the port to listen on (default 3000).
- `NODE_VERSION`: set to 22 in `render.yaml`, so Render uses that version.
- `TRUST_PROXY=1`: set this when the site runs behind a reverse proxy, so
  rate limiting uses the real client IP (`True-Client-IP`, then the last
  `X-Forwarded-For` entry). Never set it without a proxy in front: anyone
  could fake those headers.

## Deploying

The server runs as a single Node process and needs a host that allows
long-lived connections (for example Render, Railway, Fly.io, or a VPS).
Serverless platforms that cut connections after a few seconds are not a good
fit for the live stream.
