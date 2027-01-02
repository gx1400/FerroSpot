# Reverse proxies

FerroSpot can sit behind a reverse proxy such as Caddy, nginx or Traefik
(#205, decision 68), on a host name of its own or under a sub-path such as
`/ferrospot/` (decision 84). Behind one, FerroSpot's socket peer is the proxy, not
the browser: without help it would count every visitor as the proxy for the
sign-in limits, couldn't tell that the browser used HTTPS, and would check
the proxy's `Host` instead of the name people typed. The settings below tell
FerroSpot which proxies to believe.

> **Tested and untested examples:** the two Caddy sub-path setups under
> [Serving under a sub-path](#serving-under-a-sub-path) run in the UX suite
> on every pull request (`scripts/ux-test.sh`, `web/e2e/base-path.e2e.ts`).
> The other examples on this page, marked **untested**, have not been run
> against a real proxy; the header handling behind them is covered by unit
> and router tests.

## Settings

All optional. With none of them set, FerroSpot behaves exactly as it did
before #205.

| Setting | Environment | Default | Meaning |
|---|---|---|---|
| `[web] trusted_proxies` | `FSP_TRUSTED_PROXIES` (comma-separated) | empty | Proxies whose forwarded headers are believed: IP addresses or ranges (`127.0.0.1`, `172.16.0.0/12`, `::1`, `fd00::/8`), at most 32. A bare address means that one address. Every address (`0.0.0.0/0`, `::/0`) is refused. |
| `[web] forwarded_headers` | none | `"x-forwarded"` | Which header family is read: `"x-forwarded"` (`X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`; what Caddy, nginx and Traefik send), `"forwarded"` (RFC 7239 `Forwarded`) or `"both"` (both families must be present and name the same hops, scheme and host). |
| `[web] public_url` | `FSP_PUBLIC_URL` | none | The address people use, such as `https://hotspot.example.net`: http or https, a host, an optional port and path, no query or fragment. When set, it is the browser's host and scheme for every request through a trusted proxy, and its path is the browser's base path (see [below](#serving-under-a-sub-path)). |
| `[web] base_path` | `FSP_BASE_PATH` | none | Serve everything under this path, such as `/ferrospot`, for a proxy that passes the path through unchanged. Letters, digits, `- . _ ~` between single slashes, at most 64 characters; `/` is the root. Unset: `public_url`'s path, else the root. |

**Pick a family your proxy always sets or overwrites.** FerroSpot reads only
the configured family, whatever headers a request carries, so a client
can't switch to a header its proxy passes through untouched.

The environment wins over the config file, as for the other `FSP_*`
overrides. A bad environment value is logged as an error and fails closed:
a bad `FSP_TRUSTED_PROXIES` trusts no proxy at all (not even the config
file's list), and a bad `FSP_PUBLIC_URL` or `FSP_BASE_PATH` is ignored. The config file's
values are checked when they are applied, like every other setting.

```toml
[web]
trusted_proxies = ["127.0.0.1", "::1"]   # Caddy or nginx on the same host
# forwarded_headers = "x-forwarded"
# public_url = "https://hotspot.example.net"
```

At startup, and whenever the settings change, the log says what is trusted:

```text
INFO reverse proxy: forwarded headers are read from trusted proxies only: 2 trusted (127.0.0.1/32, ::1/128), forwarded_headers x-forwarded, public_url none, base path /
```

## What FerroSpot does with them

**Trust model.** Only a request whose own TCP connection comes from an
address in `trusted_proxies` may say who the client is, whether the browser
used HTTPS and which name it asked for. From anyone else, forwarded headers
are ignored completely. That is why the defaults are safe: the list is empty,
so nobody is believed, and the server sees what it always saw.

From a trusted proxy:

- **The client** is found by walking the `X-Forwarded-For` (or
  `Forwarded: for=`) hops from the right, the end the nearest proxy wrote,
  skipping addresses that are trusted proxies themselves. The first address
  that isn't is the client. Anything to the left of it was sent by the client
  and is never read, not even when it is malformed, so a client can't
  pretend to be someone else. If every hop is a trusted proxy, the leftmost
  is the client. IPv6 hops may be in brackets with a port
  (`"[2001:db8::1]:4711"`).
- **Unknown client.** When the proxy's own hops don't name a client (no
  header, `unknown`, an obfuscated `_name`, a malformed element, bytes that
  aren't ASCII, or more than 32 hops), the client is *unknown*. An unknown
  client matches no address list (`[metrics] allow`), and all unknown
  clients share one sign-in limit. The proxy's own address is never used
  instead.
- **HTTPS and host** come from `public_url` when it is set; the forwarded
  ones are then not read at all. Otherwise from the rightmost
  `X-Forwarded-Proto` and `X-Forwarded-Host` values, or the nearest
  `Forwarded` element's `proto=` and `host=`. Without them, a request counts
  as HTTPS only if it came over FerroSpot's own HTTPS listener, and the host
  is `Host`.
- **Limits** keep this cheap on a Pi Zero 2 W: headers are read from the
  right only as far as needed, at most 32 hops and 8 KiB of `Forwarded`.

These results are used for:

| What | Behind a trusted proxy |
|---|---|
| `Host` check (decision 17) | The forwarded host (or `public_url`'s) **and** the proxy's own `Host` must both pass the allowlist; an omitted port means the browser's scheme's default. `public_url`'s host is always accepted. |
| `Origin` check on `/api/*` | The browser's `Origin` must match the forwarded host, port and scheme, or `public_url`'s origin. |
| Session cookie | Gets `Secure` when the browser used HTTPS: FerroSpot's own TLS, `https` from a trusted proxy or its `public_url`, or a request to `public_url`'s host when that is `https`. `X-Forwarded-Proto: https` or `Forwarded: proto=https` from anyone also counts (stricter only). Plain-HTTP visits at the hotspot's LAN address still get a cookie the browser keeps. Its `Path` is the base path (`/` without one). |
| Sign-in limits | Counted per resolved client, not per proxy, so one guessing client doesn't lock everyone out. |
| Live streams without sign-in | At most 4 per resolved client (decision 146). Behind a proxy that isn't trusted, all viewers count as one client. |
| `[metrics] allow` | Checks the resolved client's address; an unknown client never passes. |
| Log lines | `signed in` and `failed sign-in` show the resolved client, or `unknown`. |
| HTTPS redirect (`[web.tls] redirect_http`) | Not applied when the proxy says the browser used HTTPS (`https` forwarded, or an https `public_url`): the browser is on HTTPS already. A request from the proxy that says `http`, or none, and every request from anyone else, is redirected as without a proxy. |

The proxy's own `Host` is still checked so that a proxy which passes a
client's `X-Forwarded-Host` through can't open the API to any name. Caddy,
Traefik and the nginx example below pass the browser's `Host` on, which is
the public name; a proxy that rewrites `Host` must use a name the allowlist
accepts, such as `127.0.0.1:8080` (always accepted on the listen port), or
add its name to `FSP_ALLOWED_HOSTS`.

FerroSpot's own HTTPS marker (`ViaTls`, decision 24) is not changed by a
proxy: it still means "came over FerroSpot's own TLS listener".

## Checking it

`GET /api/v1/https` (signed in only; viewers of the anonymous dashboard get
`401` and see none of it) has a `proxy` object next to the HTTPS fields:

```json
"proxy": { "trusted": 2, "public_url": "https://hotspot.example.net", "via_https": true }
```

- `trusted`: how many addresses or ranges are trusted proxies in effect
  (from `FSP_TRUSTED_PROXIES` or the config file). `0` means forwarded
  headers are ignored.
- `public_url`: the public URL in effect, or `null`.
- `via_https`: this request came through a trusted proxy that said the
  browser used HTTPS. Open the API through the proxy: `true` there and
  `false` at the LAN address shows the proxy is trusted and passes the
  scheme on.

## Serving under a sub-path

FerroSpot can share a host name with other sites, at a path such as
`https://example.net/ferrospot/` (#205 part B, decision 84). The same image
serves any path; nothing is rebuilt. Two prefixes matter:

- **Where requests arrive** (the *mount*): `[web] base_path`
  (`FSP_BASE_PATH`), else `public_url`'s path, else the root. Use it when the
  proxy passes the path through unchanged. FerroSpot serves every route under
  it, the API, the event streams, `/metrics` and the web app, and answers
  `404` for anything outside it, except `GET /api/v1/health` at the root
  (container health checks and `ferrospot --wait-idle` call it there). The
  mount without its trailing slash (`/ferrospot`) is redirected to
  `/ferrospot/` with a `307`, and so is a `GET` or `HEAD` for the root, `/`
  (#542). A proxy that passes TLS through untouched (routing by SNI, such
  as Traefik's `tls.passthrough`) can't see paths, so without this a user
  who types `https://<host>/` would get a blank page. The root's target is
  the base and nothing else: never the `Host` or anything in the request
  path or query.
- **Where the browser sees the app** (the *base*): for a request through a
  trusted proxy, `public_url`'s path when it is set; otherwise the proxy's
  `X-Forwarded-Prefix` in front of the mount. For everyone else, the mount.
  The page is told its base (`<meta name="ferrospot-base">` in
  `index.html`), and the session cookie's `Path`, redirects and every URL the
  app builds use it.

`X-Forwarded-Prefix` is read only from a trusted proxy, only with
`forwarded_headers = "x-forwarded"` (the default) or `"both"` (`Forwarded`
has no prefix), and only when `public_url` isn't set. Like the other
forwarded headers, **the proxy must overwrite, not append, it**; the
rightmost value is read. It is checked like `base_path` (no `..`, `//`,
`%`, query, fragment, control or non-ASCII characters, at most 64), and a
malformed one is ignored. `index.html` says `Vary: X-Forwarded-Prefix`
whenever a trusted proxy is configured, so a cache in front keeps one copy
per prefix (it is `no-cache` anyway).

Config file checks: `base_path` must be the same as `public_url`'s path when
both name one, or `/` for a proxy that strips that path. A `FSP_BASE_PATH`
that disagrees with `public_url` is logged as an error at startup.

Prometheus scrapes `/ferrospot/metrics` under a mount (`metrics_path`).

### Caddy, path passed through (tested)

```text
example.net {
	handle /ferrospot* {
		reverse_proxy 127.0.0.1:8080
	}
}
```

```toml
[web]
trusted_proxies = ["127.0.0.1", "::1"]
public_url = "https://example.net/ferrospot"   # its path is the base path
```

### Caddy, path stripped (tested)

`handle_path` takes `/ferrospot` off before proxying, so FerroSpot serves at
its root and needs the prefix in a header. Caddy sets the header with
`header_up`, which replaces anything a client sent:

```text
example.net {
	handle_path /ferrospot/* {
		reverse_proxy 127.0.0.1:8080 {
			header_up X-Forwarded-Prefix /ferrospot
		}
	}
}
```

```toml
[web]
trusted_proxies = ["127.0.0.1", "::1"]
# No public_url path here, or set base_path = "/" next to it.
```

A bare `/ferrospot` (no slash) doesn't match `handle_path /ferrospot/*`;
add `redir /ferrospot /ferrospot/ 307` if people type it.

### nginx (untested)

Path passed through: `proxy_pass` without a URI keeps `/ferrospot/...`.

```text
location /ferrospot/ {
    proxy_pass http://127.0.0.1:8080;
    # the proxy_set_header lines and timeout from the nginx example below
}
```

with `base_path = "/ferrospot"` (or a `public_url` with that path).

Path stripped: `proxy_pass` with a trailing `/` replaces `/ferrospot/` with
`/`; send the prefix yourself (`proxy_set_header` replaces a client's):

```text
location /ferrospot/ {
    proxy_pass http://127.0.0.1:8080/;
    proxy_set_header X-Forwarded-Prefix /ferrospot;
    # the other proxy_set_header lines and timeout from the nginx example below
}
```

with no `base_path` (or `base_path = "/"` next to a `public_url` path).

### Traefik (untested)

Path passed through: a `PathPrefix` rule and `base_path = "/ferrospot"`.

```yaml
      traefik.http.routers.ferrospot.rule: "Host(`example.net`) && PathPrefix(`/ferrospot`)"
```

Path stripped: Traefik's `StripPrefix` middleware removes the prefix and
sets `X-Forwarded-Prefix` itself; leave `base_path` unset.

```yaml
      traefik.http.routers.ferrospot.rule: "Host(`example.net`) && PathPrefix(`/ferrospot`)"
      traefik.http.routers.ferrospot.middlewares: "ferrospot-strip"
      traefik.http.middlewares.ferrospot-strip.stripprefix.prefixes: "/ferrospot"
```

## Streams and timeouts

The dashboard keeps two Server-Sent Events streams open
(`/api/v1/status/stream` and `/api/v1/stream`). FerroSpot answers them with
`Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, which
tells nginx not to buffer them. The status stream sends a `heartbeat` every
5 seconds, so an idle timeout of 30 seconds or more never closes it.

Applying settings while a call is on air can wait for the call to end:
`PUT /api/v1/config?when=idle` sends nothing back for up to **10 minutes**.
Give the proxy a read (response) timeout of at least 11 minutes for
FerroSpot, or that apply fails at the proxy. Nothing is applied when the
proxy gives up, because FerroSpot drops the wait when the connection closes.
Cloudflare's edge closes a request that sends nothing for 100 seconds, so
behind Cloudflare a long wait for a call fails the same safe way.

## Examples

These are examples to start from, **untested** (see the note at the top). Replace `hotspot.example.net` with your name. Check the address
FerroSpot sees the proxy connect from before you trust it: a failed sign-in
logs it as `client=` while `trusted_proxies` is still empty.

**The proxy must overwrite, not append, every forwarded header FerroSpot
reads** (`X-Forwarded-For` as the first proxy, `X-Forwarded-Proto`,
`X-Forwarded-Host`, or `Forwarded` with `forwarded_headers = "forwarded"`).
Each example says whether that needs a setting.

FerroSpot runs with `--network host`, so a proxy on the same host reaches it
at `127.0.0.1:8080` and `FSP_LISTEN` can stay on loopback. A proxy in a
Docker bridge network, or on another machine, needs FerroSpot to listen
beyond loopback (`FSP_LISTEN=0.0.0.0:8080`), which needs an admin account
first (decision 41); then trust only that proxy's address.

### Caddy

No setting needed: Caddy replaces any `X-Forwarded-For`, `-Proto` and
`-Host` a client sent (unless you give Caddy its own `trusted_proxies`),
passes `Host` through, and streams `text/event-stream` responses without
buffering.

```text
hotspot.example.net {
	reverse_proxy 127.0.0.1:8080
}
```

```toml
[web]
trusted_proxies = ["127.0.0.1", "::1"]
public_url = "https://hotspot.example.net"
```

### nginx

nginx passes client headers through unless told otherwise, so set each one.
`proxy_set_header` replaces what the client sent; `X-Forwarded-For
$remote_addr` (not `$proxy_add_x_forwarded_for`, which appends) makes nginx
the only writer.

```text
server {
    listen 443 ssl;
    server_name hotspot.example.net;
    # ssl_certificate ...; ssl_certificate_key ...;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header Forwarded "";
        proxy_read_timeout 11m;
    }
}
```

If nginx is itself behind another proxy that overwrites `X-Forwarded-For`,
use `$proxy_add_x_forwarded_for` and trust the outer proxy too.

### Traefik (Docker labels)

No setting needed as long as Traefik's entry point has no
`forwardedHeaders.trustedIPs` or `insecure`: Traefik then drops the
`X-Forwarded-*` headers a client sent and writes its own. With FerroSpot on
the host network, point the service at the host:

```yaml
services:
  ferrospot:
    network_mode: host
    environment:
      FSP_LISTEN: "0.0.0.0:8080"
      FSP_TRUSTED_PROXIES: "172.17.0.0/16"   # Traefik's Docker network; check yours
      FSP_PUBLIC_URL: "https://hotspot.example.net"
    labels:
      traefik.enable: "true"
      traefik.http.routers.ferrospot.rule: "Host(`hotspot.example.net`)"
      traefik.http.routers.ferrospot.entrypoints: "websecure"
      traefik.http.routers.ferrospot.tls: "true"
      traefik.http.services.ferrospot.loadbalancer.server.port: "8080"
```

## Security notes

- **Never trust every address.** `0.0.0.0/0` and `::/0` are refused; a wide
  range such as `10.0.0.0/8` lets anything on it claim to be anyone. Trust
  the proxy's address, or the smallest network it connects from.
- **The proxy must overwrite, not append, what the client sent** for the
  family FerroSpot reads. A proxy that passes a client's `X-Forwarded-Host`
  or `-Proto` through lets that client choose them; set `public_url` to take
  host and scheme out of the headers altogether.
- **A proxy on the same host must send `X-Forwarded-For`** (or `Forwarded`),
  and be listed in `trusted_proxies`. FerroSpot gives the host's IP addresses
  to its own kiosk, a request from loopback with no forwarded header (decision
  145). A same-host proxy that sends none, as nginx's bare `proxy_pass` does,
  makes every visitor look like that kiosk.
- **Only the proxy should reach FerroSpot.** With `FSP_LISTEN` on loopback,
  only programs on the same host can. Beyond loopback, anyone who can reach
  the port talks to FerroSpot directly; their forwarded headers are ignored
  (they aren't a trusted proxy), and they still need to sign in.
- **A sub-path is no security boundary.** Other sites on the same host name
  share the browser origin with FerroSpot: their scripts can call its API
  with the visitor's session. Share a host name only with sites you trust as
  much as FerroSpot itself, or give it a host name of its own.
- **`redirect_http`** (`[web.tls]`) redirects plain HTTP to FerroSpot's own
  HTTPS port (keeping the mount). Requests from a trusted proxy that says the browser used
  HTTPS are served, not redirected, so it can stay on behind a proxy that
  terminates HTTPS. A proxy that isn't in `trusted_proxies`, or doesn't
  send `X-Forwarded-Proto: https` (or `Forwarded: proto=https`, or set an
  https `public_url`), still gets every request redirected to FerroSpot's
  HTTPS port, which the browser usually can't reach through the proxy:
  leave `redirect_http` off for such a setup.
