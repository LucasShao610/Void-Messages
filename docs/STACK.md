# The stack, and why

Void Messages uses a deliberately small stack: one Node.js process with no
dependencies, plain HTML, CSS and JavaScript in the browser, and Render for
hosting. Each part is explained below, with why it was chosen over the
obvious alternatives.

## Server: Node.js with its built-in `http` module

**What it is:** [server.js](../server.js) uses only modules that ship with
Node. There's no Express or other framework, and `npm install` installs
nothing.

**Why:**
- **The site is small.** It needs three routes: the page, `/send` and
  `/stream`. A framework would add hundreds of files of other people's code
  to do what about 30 lines already do.
- **No dependencies means no supply-chain risk.** There's nothing to keep
  updated and no outside package that could be compromised.
- **Node suits this kind of work.** The server mostly holds many idle
  connections open and occasionally pushes a few bytes down all of them.
  Node's event loop does that efficiently on one thread.

**Trade-off:** routing, reading request bodies, the security headers and the
rate limits are all hand-written. That's more code to get right. At this
size it's still easier to read than a framework.

## Live updates: Server-Sent Events (SSE)

**What it is:** each open page keeps one long HTTP request to `/stream`, and
the server writes each new message down it. Sending a message is a separate,
ordinary `POST /send`.

**Why SSE rather than the alternatives:**
- **Versus WebSockets:** WebSockets allow traffic in both directions over one
  connection, but here the server → browser direction is the only constant
  traffic. Browsers send a message only now and then, so a normal POST is
  enough. SSE is plain HTTP, so it passes through Render's and Cloudflare's
  proxies without special set-up. The browser's built-in `EventSource`
  reconnects by itself after a drop. A WebSocket server would need a
  library, or a lot of hand-written code to handle the protocol.
- **Versus polling** (asking "anything new?" every few seconds): polling
  adds delay and wastes requests, and it gets worse as more people visit.

**Trade-off:** browsers limit how many SSE connections one site can have
open over older HTTP/1.1 connections (about 6 per browser). That only
matters if someone opens many tabs, and Cloudflare serves the site over
HTTP/2, where the limit doesn't apply.

## Storage: memory only, no database

**What it is:** the last 20 messages sit in a JavaScript array. A restart
clears them.

**Why:**
- **It suits the theme.** Messages are meant to fade into the void, and
  keeping nothing is also the strongest privacy guarantee.
- **No database means less to run,** pay for and secure. Render's free plan
  has no free permanent storage anyway.

**Trade-off:** the site can only run as **one process**. Two copies of the
server wouldn't see each other's messages. If it ever outgrew one process,
the fix would be a small shared message channel such as Redis, so every copy
hears every message. One Node process can comfortably serve the 1,000
connections the code allows.

## Front end: plain HTML, CSS and JavaScript

**What it is:** [index.html](../public/index.html),
[style.css](../public/style.css) and [app.js](../public/app.js), served as
they are. There's no React, no build step and no bundler.

**Why:**
- **The page is tiny:** one text box, a counter, and messages placed at
  random. A framework would add more code than the whole app.
- **Nothing to build:** what's in the repo is exactly what browsers run, so
  deploying is just copying files.
- **Easier to make secure:** with no inline scripts, the site can use a
  strict security policy. Messages are inserted as plain text
  (`textContent`), so a message can never run as code.

**Trade-off:** if the interface grew (accounts, settings, several pages),
keeping things in sync by hand would get tedious, and a small framework
would start to make sense.

## Hosting: Render, deployed from GitHub

**What it is:** pushing to `main` on GitHub triggers Render to deploy within
about 30–60 seconds. [render.yaml](../render.yaml) describes the service in
code.

**Why:**
- **It allows long-lived connections.** That ruled out serverless hosts such
  as Vercel, which run code as short-lived functions that are cut off after a
  few seconds. That doesn't work for a stream that stays open. Render runs
  an ordinary, always-on process.
- **It's free,** and it handles HTTPS and certificates for you.
- **Cloudflare comes included.** Render puts its own Cloudflare in front of
  every site, which adds protection against attacks and supplies the
  trustworthy visitor address that the rate limits rely on.
- **Settings live in code.** Because `render.yaml` is in the repo, the
  set-up is versioned alongside the code rather than existing only as clicks
  in a dashboard.

**Trade-off:** on the free plan, Render puts the site to sleep after about
15 minutes with no visitors. The next visitor waits roughly 30–60 seconds
for it to wake, and the restart wipes the void. The page's automatic
reconnect and its 15-second send time limit soften this. The paid plan
(about $7 a month) keeps the site always on.

## Summary

| Need | Choice | Main alternative rejected |
|---|---|---|
| Server | Node, built-in `http` | Express (adds dependencies for 3 routes) |
| Live push | Server-Sent Events | WebSockets (needs a library; one direction is enough) |
| Storage | Memory | A database (goes against the theme; more to run) |
| Front end | Plain HTML, CSS, JS | React (bigger than the app itself) |
| Hosting | Render + GitHub | Serverless hosts like Vercel (cut off long connections) |

The common thread is to use the fewest moving parts that do the job, which
suits a small, short-lived, anonymous site. It's built for one server and a
modest crowd. If it took off, the first changes would be a paid Render plan
so it never sleeps, then Redis so more than one process could run.
