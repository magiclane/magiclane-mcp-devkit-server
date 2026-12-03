# HTTP Server Setup Guide

The DevKit server also runs as a Streamable HTTP MCP server for web applications, remote agents and clients that cannot spawn a process.

## Starting the server

From npm, with no clone: the package's second command, `magiclane-devkit-mcp-http`, is the HTTP server. Set the variables in your shell first, so that no key is written on a command line, where other users of the computer could read it.

macOS / Linux:

```bash
export MAGICLANE_SECRET_KEY="mlsk_..."
npx -y -p @magiclane/mcp-devkit-server magiclane-devkit-mcp-http
```

Windows (PowerShell):

```powershell
$env:MAGICLANE_SECRET_KEY = "mlsk_..."
npx -y -p @magiclane/mcp-devkit-server magiclane-devkit-mcp-http
```

From a clone of this repository, where the npm scripts also read the project's `.env`:

```bash
npm install
npm run build
npm run start:http
# or from source, without a build:
npm run dev:http
```

The server listens on `http://127.0.0.1:3000/mcp`, on this computer only. Check it with `curl http://127.0.0.1:3000/health`. It needs Node.js 22.12 or newer.

Endpoints:

- `POST /mcp` - the MCP endpoint (stateless: a fresh MCP server is created per request)
- `GET /metrics` - Prometheus text: memory, uptime, and request and per-tool durations as summaries (quantiles of the last 1000, count and sum since the start); needs the key, like `/mcp`
- `GET /health` - liveness; the only request that needs no key (`HEAD` works too). A server that listens on this computer only (`127.0.0.1`, `localhost` or `::1`, and no `MCP_TRUST_PROXY`) answers it only when it is asked as one of those names, and refuses any other `Host` with `403`

## Environment

| Variable                                                           | Default           | Purpose                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAGICLANE_SECRET_KEY`                                             | -                 | Secret key, with the levels for the tools this server offers. Without `MCP_AUTH_TOKEN`, also the key clients must present (see Authentication). Not needed by a server that offers the offline maps tools alone; such a server must have `MCP_AUTH_TOKEN`.                                                                                                                          |
| `MCP_AUTH_TOKEN`                                                   | -                 | The key clients present instead of the secret key, at least 32 characters, with at least 8 different ones. Required when `MCP_HOST` is anything but `127.0.0.1`, `localhost` or `::1`: without it the server does not start there.                                                                                                                                                  |
| `MCP_PORT` / `MCP_HTTP_PORT`                                       | `3000`            | Listen port.                                                                                                                                                                                                                                                                                                                                                                        |
| `MCP_HOST`                                                         | `127.0.0.1`       | Bind address. Any address but `127.0.0.1`, `localhost` and `::1` needs `MCP_AUTH_TOKEN`, and is logged as a warning at start.                                                                                                                                                                                                                                                       |
| `ALLOWED_ORIGINS`                                                  | none              | Comma-separated browser origins allowed to call the server, each as `scheme://host[:port]` (`https://studio.example, http://localhost:5173`). Every one is admitted. Unset: a request carrying an `Origin` header is refused.                                                                                                                                                       |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW`                             | `1000` / `900000` | HTTP rate limit per client address (requests per window in ms; the addresses of one IPv6 `/64` count as one), for requests with the key only. A value that is not a positive whole number, or a window over 2147483647 ms, stops the server.                                                                                                                                        |
| `MCP_TRUST_PROXY`                                                  | none              | The number of reverse proxies in front of the server (usually `1`). The client's address is then read from the `X-Forwarded-For` header the proxy adds, so the limits per address count each client; unset, every client behind a proxy counts as one. Needs `MCP_AUTH_TOKEN`. At most 8; `0` means none, and any other value that is not a positive whole number stops the server. |
| `MCP_MAX_BODY_BYTES`                                               | `41943040`        | Largest request body, in bytes. The default is 40 MiB, what the portal accepts for a style, so a style that can be saved can be sent here. Only a body that carries a style document may be that large; any other is held to 1 MiB. A value that is not a positive whole number stops the server.                                                                                   |
| `MAGICLANE_TOOLSETS`                                               | `all`             | Tool groups to offer (`styles`, `projects`, `offline_maps`, comma-separated, or `all`); applies to every request.                                                                                                                                                                                                                                                                   |
| `MAGICLANE_OFFLINE_MAPS_API_KEY` / `MAGICLANE_OFFLINE_MAPS_SECRET` | -                 | An application's API token and its secret, for the offline maps tools only. Both or neither: without them `offline_maps` is left out.                                                                                                                                                                                                                                               |
| `HTTP_TIMEOUT_SECONDS`, `VERBOSE`                                  | `30`, `false`     | As for the stdio server.                                                                                                                                                                                                                                                                                                                                                            |

## Authentication

The HTTP server is single-tenant: it talks to the portal with the configured `MAGICLANE_SECRET_KEY`, and every client request must present the server's access key, either as

```
magiclane-access-key: <access key>
```

or as `Authorization: Bearer <access key>`. The access key is:

- **`MCP_AUTH_TOKEN`, when it is set.** Clients then never hold the secret key, which stays on the server, and the secret key is no longer accepted from them. A token that leaks is replaced by restarting the server with another; the secret key is not touched.
- **The secret key itself, when `MCP_AUTH_TOKEN` is not set.** This is allowed only for clients on this computer: the server must listen on `127.0.0.1`, `localhost` or `::1`, and a request must be addressed to one of those names and carry no `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host` or `X-Real-IP` header. Any other request is refused with `403`.

On any other address the server does not start without `MCP_AUTH_TOKEN`. Make a token with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

A token must:

- be at least 32 characters long, of which at least 8 different ones (one letter repeated is long and still easy to guess);
- have no spaces, line breaks or characters outside plain ASCII;
- not be the secret key.

Any other value stops the server at startup. The server compares the SHA-256 digests of the presented key and its own, so the time a check takes says nothing about the key.

**On a computer that other people also use, set `MCP_AUTH_TOKEN` for a server on this computer too.** Without it, clients send the secret key, and nothing shows them that this server is the one listening: while it is stopped, a program another user starts on the same port receives the key. Point clients at `127.0.0.1`, not `localhost`: the server listens on `127.0.0.1` (IPv4 only) by default, and a client that tries `localhost` as `::1` first can reach a program another user started there.

The access key crosses the network with every request, so put the server behind TLS before exposing it beyond localhost.

### Behind a reverse proxy

**A reverse proxy needs `MCP_AUTH_TOKEN`, also one on the same machine.** Without a token, every remote user of the proxy would have to hold the portal secret key. The server refuses requests that show they came through a proxy, but a proxy can hide that (nginx, by default, sends `Host: 127.0.0.1:3000` and no forwarding header), so the check cannot be relied on: set the token.

Also set `MCP_TRUST_PROXY` to the number of proxies in front of the server, usually `1`:

- The server then counts each client by the address the proxy reports in `X-Forwarded-For`. Without it every client arrives from the proxy's address, and they share one rate limit and one limit of refused requests.
- The proxy must write that header itself, or add the address to it (in nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`). One that passes a caller's own header on unchanged lets the caller write the address it is counted under.
- Only an address counts; any other text there is counted as the proxy's own connection.
- Name only proxies you run. Each one named is trusted to report the address of whoever connects to it, and a number that is too large lets a caller write the address it is counted under.

### Requests without the key

- They are refused with `401` before their body is read, so the refusal carries `"id": null`.
- They do not count against the rate limit, so they cannot shut out the clients that have the key, even behind a proxy that `MCP_TRUST_PROXY` does not name, where every client arrives from one address.
- They have a limit of their own: after 20 in a minute from one address, that address gets `429` with a `Retry-After` header until its minute is over. The addresses of one IPv6 `/64`, which is what one subscriber holds, count as one address. A request with the matching key is never refused by this limit.

### Bodies, time limits and connections

- **Body:** a body is read only on `POST /mcp`; on any other route it is ignored. A body sent in chunks, with no length announced, is answered `413` as soon as it passes the limit.
- **Answer before the body has arrived:** the server takes only a little more of the body and then closes the connection. That is 64 KiB within 2 seconds from a caller without the key, enough for an ordinary request to get its answer, and 64 MiB within 10 seconds from one with the key, so that a style over the limit gets its `413`.
- **Time:** a whole request must arrive within 2 minutes, and its headers within 15 seconds.
- **Batch:** one request may carry at most 10 JSON-RPC messages; a larger batch, or an empty one (`[]`), is refused with `400`.
- **Connections:** at most 32 open from one address over which no request with the key has come yet (an IPv6 address counts with its /64), and 1,024 connections in all. Behind a reverse proxy named with `MCP_TRUST_PROXY`, where every connection comes from the proxy, only the total counts. A connection over which the key has come no longer counts against its address, so clients with the key never keep each other out, even when they all connect from `127.0.0.1`.
- **At a connection limit:** a new connection takes the place of the oldest one over which no request with the key has come, so a caller without the key who holds connections open keeps no client out. A new connection is refused only when all 1,024 have shown the key: its first request is answered `503` with `Retry-After: 5`, and the connection is closed. This covers connections that are held open, not a flood: a caller who opens thousands of new connections a second from a client's own address (the same computer, or the same network behind one address) can still take the place of that client's connection before its key is read.
- **Disconnect:** a client that disconnects ends its tool calls. A read from the portal that is in flight is given up, and nothing more is sent for the call, a retry included. A create or a save that was already sent is left to finish, so that it is not cut off halfway. Closing the connection is how a client cancels a call here: a `notifications/cancelled` message reaches a server that does not know the call, since every request has a server of its own, so the call runs to its end.

### Errors and logging

Every error the server answers is a JSON-RPC error object, never an HTML page. The detail goes to the server log only. Three answers are Node's own and have no body: a `400` for a request line or header it cannot read, a `431` for headers that are too large, and a `408` for headers that never end. They are sent before the server sees a request.

| Status | When                                                                                                                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | A request target that is not a path (such as `http://host/mcp` in place of `/mcp`) or that carries a fragment (`#`), a body that is not JSON, a batch of more than 10 messages or of none, or a `Host` header that names no host. |
| `413`  | A body over `MCP_MAX_BODY_BYTES` (also after decompression), one that holds more than 1 MiB beside the style documents it carries, or one with more than 1,000,000 JSON values.                                                   |
| `415`  | A body in a charset other than UTF-8, or packed with anything but gzip, deflate or br (zstd included, on every Node version).                                                                                                     |
| `417`  | An `Expect` header other than `100-continue`. As after any refusal before the key is checked, the server takes only 64 KiB more of the body, within 2 seconds.                                                                    |
| `503`  | A connection refused because every connection the server can hold has shown the key; the answer carries `Retry-After`.                                                                                                            |
| `500`  | Anything unexpected, with a generic message.                                                                                                                                                                                      |

Warnings and errors are always logged:

- A request without a matching key, a refused browser origin (cut to 60 characters), a request refused for not coming from this computer, a request refused before the server's checks (a target that is not a path or that carries `#`, or an `Expect` header other than `100-continue`), and a refused body each write one line. A request refused before the server's checks writes a line that names only the reason.
- The first four come from callers who have shown no key, so each writes at most 10 lines a minute. The rest are counted (those before the checks as "requests refused as malformed"), and the count is written with the next such warning after that minute.
- With `VERBOSE` on, a request is also logged by its method and, for a tool call, the tool name and summarized arguments, in printable ASCII: any other character, an accented letter included, appears as a `\u` escape. A request whose client went away before its answer was sent is logged as "Client disconnected before the answer was sent", not as handled successfully. The body itself is never logged.

## Differences from the local server

No tool takes a file `path`. On the local (stdio) server `create_style`, `update_style` and `validate_style` can read the style JSON from a file and `download_style` can write the download to one, but over HTTP a path would name a file on the server, not on the client, so the HTTP server does not offer it, nor the `overwrite` and `tokenPath` inputs that go with files:

- `create_style`, `update_style` and `validate_style` take the style JSON inline as `data` (`validate_style` also takes a style `id`).
- `download_style` returns the download in the result: `json` as `data`, `proto` base64-encoded and only up to 2 MiB. For a larger `.style` file, use the local server with a `path`.
- `get_api_key` and `create_api_key` never show the full API key: they have no `revealToken`, so a client that approves read-only tools by itself cannot put a key into the conversation. The key is shown masked; see the full key in the developer portal.
- `download_offline_map` is not offered: offline maps are hundreds of MB to several GB and go to a file. `list_offline_map_versions` and `list_offline_maps` work, with `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET` set on the server.

## Client configuration

Each client presents the server's key in the `magiclane-access-key` header (or as `Authorization: Bearer <key>`): `MCP_AUTH_TOKEN`, or the secret key when the server has no token. Clients write the entry differently. In each snippet, replace the address with your server's.

**Grok Build**, formerly Cursor (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "magiclane-access-key": "${env:MCP_AUTH_TOKEN}"
      }
    }
  }
}
```

`${env:MCP_AUTH_TOKEN}` takes the key from the environment Grok Build was started in, so it is not written into the file: set the variable before starting Grok Build. When the server has no token, name the variable that holds the secret key instead. Never write a key itself into a `.cursor/mcp.json` of a project that is committed.

**VS Code** (`.vscode/mcp.json`, or the user `mcp.json`): the list is `servers`, not `mcpServers`, and the entry needs `"type": "http"`. An input keeps the key out of the file:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "Key of the Magic Lane DevKit HTTP server",
      "password": true
    }
  ],
  "servers": {
    "magiclane-devkit": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "magiclane-access-key": "${input:magiclane-access-key}"
      }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`): a server in this file is a command that Claude Desktop starts, and a custom connector cannot send the key header, so the [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge connects to the HTTP server and passes the header on. Write the header without a space after the colon: the space would split the argument on Windows.

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:3000/mcp",
        "--header",
        "magiclane-access-key:${MAGICLANE_ACCESS_KEY}"
      ],
      "env": {
        "MAGICLANE_ACCESS_KEY": "<MCP_AUTH_TOKEN, or the secret key when the server has no token>"
      }
    }
  }
}
```

For a server on another computer, give its `https://` address; `mcp-remote` refuses a plain `http://` address other than `localhost` and `127.0.0.1` unless `--allow-http` is added. When Claude Desktop runs on the same computer as the server, the local (stdio) server is simpler: see the [Claude Desktop Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/claude-desktop-setup.md).

**Android Studio** (Settings → Tools → AI → MCP Servers): the address goes in `httpUrl`. The [Android Studio Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/android-studio-setup.md) has the steps.

**Claude Code and other clients:** see the [Other Clients Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/other-clients-setup.md).

## Inspecting

```bash
npm run inspect:dev:http   # HTTP server + MCP Inspector v2 web UI
npm run inspect:http:cli   # tools/list against a running HTTP server, no browser
```

`scripts/inspect-http.mjs` reads the access key from the environment or `.env` (`MCP_AUTH_TOKEN` when it is set, otherwise `MAGICLANE_SECRET_KEY`) and gives it to the Inspector as the `magiclane-access-key` header, in a session config file only you can read (`--config`), not on the command line; the file is deleted when the Inspector ends. The secret key is sent only to a server on `127.0.0.1`, `localhost` or `[::1]`: for a server at any other address, set `MCP_AUTH_TOKEN`, or the script stops with a message. If the web UI does not connect, set that header in its sidebar. Both scripts connect to where a server with the same settings listens: `MCP_HOST` and `MCP_PORT` (or `MCP_HTTP_PORT`) when they are set, `http://127.0.0.1:3000/mcp` otherwise. For a server at any other address, set `MCP_HTTP_URL` to its full `/mcp` address. It must be an `http` or `https` address, and an empty one counts as unset. The Inspector version is pinned: `scripts/inspector.mjs` asks npx for 2.13.0 exactly, on every system. v2 needs Node 22.19 or newer.

## Docker

```bash
docker build -t magiclane-mcp-devkit .
docker run --rm -p 127.0.0.1:3000:3000 -e MAGICLANE_SECRET_KEY -e MCP_AUTH_TOKEN -e MCP_HOST=0.0.0.0 magiclane-mcp-devkit node dist/devkit-server-http.esm.js
```

`-e NAME` with no value takes the value from your shell, so set `MAGICLANE_SECRET_KEY` and `MCP_AUTH_TOKEN` there first, or use `--env-file .env`. A value written on the command line can be read by other users of the computer while the container runs.

Inside the container the server must listen on `0.0.0.0` for the port mapping to reach it, so it needs `MCP_AUTH_TOKEN`; clients present that token. `-p 127.0.0.1:3000:3000` publishes the port on this computer only. The server speaks plain HTTP, so to serve other computers put a reverse proxy with TLS in front of it, and do not publish the port on every address.

The image runs the server on Node 22 as the unprivileged `node` user, and holds only the built server, its runtime dependencies and the license: the sources are bundled in a separate build stage. `docker stop` ends the server gracefully: it stops taking requests and lets the ones in progress finish, for up to 10 seconds.
