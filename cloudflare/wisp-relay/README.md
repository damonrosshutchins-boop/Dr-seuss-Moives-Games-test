# Seuss Wisp relay (Cloudflare Workers)

A Wisp v1 relay reference implementation, running entirely on Cloudflare: one
Durable Object per client websocket, TCP through `cloudflare:sockets`. Nothing
here needs a server you have to keep alive. Seuss Search v3 does not use it; see
"Relationship to Seuss Search v3" below.

```
cloudflare/wisp-relay/
  worker.mjs        relay + Durable Object
  wrangler.jsonc    bindings, migration, origins
  package.json      wrangler devDependency
```

## Deploy

```bash
cd cloudflare/wisp-relay
npm install
npx wrangler login      # once
npx wrangler deploy
```

Wrangler prints the URL, for example:

```
https://seuss-wisp-relay.<your-subdomain>.workers.dev
```

The relay endpoint is that URL with `/wisp/` on the end:

```
wss://seuss-wisp-relay.<your-subdomain>.workers.dev/wisp/
```

Check it is alive:

```bash
curl https://seuss-wisp-relay.<your-subdomain>.workers.dev/health
# {"ok":true,"service":"seuss-wisp-relay-cloudflare","protocol":"wisp-1",...}
```

## Relationship to Seuss Search v3

Search v3 no longer uses this relay. Its built-in endpoint is a community Wisp
server, and Settings rejects `workers.dev` and `onrender.com` endpoints because
Workers egress cannot reliably open TCP sockets to Cloudflare-fronted sites such
as Discord. The failure looked like `libcurl 35: SSL connect error` at the
browser even though the relay had refused the destination.

This Worker remains a reference implementation for self-hosting. If you want to
use it, put it behind a custom domain with a `wss://` endpoint on a host that is
**not** `workers.dev`, then paste that URL into **Settings → Relay → Custom**.
`cloudflare/arcade` serves a `/wisp/` endpoint for the curated player, but Search
v3 neither defaults to it nor accepts its workers.dev address.

## Policy

- Any public host and any port over TCP; UDP is not implemented (Wisp marks it
  optional).
- Private, loopback, link-local and reserved ranges are blocked (`0x48`), and
  bare IP literals are blocked unless `ALLOW_DIRECT_IP=1`.
- `ALLOWED_ORIGINS` gates the websocket upgrade so unrelated sites cannot borrow
  the relay. Add your own origin there if you host the page elsewhere.
- `ALLOW_PRIVATE_IPS=1` opens the private ranges — only do that if you understand
  it turns the relay into an SSRF probe for whoever finds it.

## Limits worth knowing

Cloudflare Workers bill per request and per CPU millisecond, and a websocket is
one long-lived connection per browsing tab. `connect()` also has per-connection
limits. This is fine for personal use; it is not a way to run a public proxy
service for free.
