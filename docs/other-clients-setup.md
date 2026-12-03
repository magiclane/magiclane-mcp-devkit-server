# Other Clients Setup Guide

The Magic Lane MCP DevKit Server works with any client that speaks the Model Context Protocol. This guide has the entry for Claude Code and what every other client needs. Claude Desktop, Grok Build (formerly Cursor), VS Code and Android Studio have guides of their own:

- [Claude Desktop Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/claude-desktop-setup.md)
- [Grok Build Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/grok-build-setup.md)
- [VS Code Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/vscode-setup.md)
- [Android Studio Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/android-studio-setup.md)

## Prerequisites

- Node.js 22.12+ (`node --version`)
- A Magic Lane secret key (`mlsk_...`) from the [developer portal](https://developer.magiclane.com/api/dashboard), under **CLI & Access**, with the levels for the tools you use: `Studio` for the style tools, `Projects` and `API keys` for the project tools
- For the offline maps tools only: an application's API token and its secret (`MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`), from Magic Lane support ([Contact us](https://www.magiclane.com/web/contact))

## What every client needs

A client connects in one of two ways.

**It starts the server itself (stdio).** This is the local server, with every tool. The client needs three things:

| Setting     | Value                                                              |
| ----------- | ------------------------------------------------------------------ |
| Command     | `npx`                                                              |
| Arguments   | `-y`, `-p`, `@magiclane/mcp-devkit-server`, `magiclane-devkit-mcp` |
| Environment | `MAGICLANE_SECRET_KEY`, and any of the optional variables below.   |

From a clone of this repository (`npm install`, then `npm run build`), the command is `node` and the one argument is the absolute path to `dist/devkit-server.esm.js`.

Most clients take this as JSON:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "mlsk_..."
      }
    }
  }
}
```

The name of the list differs between clients (`mcpServers`, `servers`), and so does the place of the file: see your client's documentation.

**It connects to a running server (Streamable HTTP).** For a client that cannot start a process, or a server shared by several clients. Start the HTTP server yourself (see the [HTTP Server Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/http-server-setup.md)) and give the client:

| Setting | Value                                                                                        |
| ------- | -------------------------------------------------------------------------------------------- |
| Address | `http://127.0.0.1:3000/mcp`, or your server's address                                        |
| Header  | `magiclane-access-key: <access key>`, or `Authorization: Bearer <access key>`                |
| Key     | The server's `MCP_AUTH_TOKEN`, or the secret key when a server on this computer has no token |

Over HTTP the tools take no file paths: `download_offline_map` is left out, and `revealToken` and `tokenPath` are not offered. The server does not use OAuth: a client that can only sign in that way, and cannot send a header, cannot connect to it directly.

## Environment variables

For a server the client starts, every setting goes in the entry's environment. For the HTTP server they are set where the server is started.

| Variable                         | Required                | Default | Purpose                                                               |
| -------------------------------- | ----------------------- | ------- | --------------------------------------------------------------------- |
| `MAGICLANE_SECRET_KEY`           | for styles and projects | -       | Secret key (`mlsk_...`) for the developer portal.                     |
| `MAGICLANE_OFFLINE_MAPS_API_KEY` | for offline maps        | -       | An application's API token for the Offline Maps API.                  |
| `MAGICLANE_OFFLINE_MAPS_SECRET`  | for offline maps        | -       | That application's secret. Set it together with the API token.        |
| `MAGICLANE_TOOLSETS`             | no                      | `all`   | Tool groups to offer: `styles`, `projects`, `offline_maps`, or `all`. |
| `MAGICLANE_FILES_DIR`            | no                      | -       | The only folder the file tools may use; must exist. Unset: any path.  |
| `HTTP_TIMEOUT_SECONDS`           | no                      | `30`    | Timeout for one outgoing request, in seconds; at most 50 is used.     |
| `VERBOSE`                        | no                      | `false` | `true` prints info and debug logs to stderr.                          |

The server reads its settings from these variables only, never from a `.env` file in the folder it is started in. Offline maps alone need no secret key: set `MAGICLANE_TOOLSETS` to `offline_maps` with the two offline maps variables.

## Claude Code

Claude Code reads the servers of a project from `.mcp.json` in the project's folder. A value written as `${NAME}` is taken from the environment Claude Code was started in, so the key is not written into the file:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${MAGICLANE_SECRET_KEY}"
      }
    }
  }
}
```

Set `MAGICLANE_SECRET_KEY` in your shell before starting `claude`. Claude Code asks once whether to use the servers of a project's `.mcp.json`. In a session, `/mcp` lists the servers and their tools.

To have the server in every project instead, add it to your user configuration with `claude mcp add-json --scope user magiclane-devkit '<the entry>'`, where the entry is the object under `"magiclane-devkit"` above. Do not pass the key itself on that command line (as `--env MAGICLANE_SECRET_KEY=mlsk_...`): other users of the computer can read the arguments of a running command, and the shell keeps them in its history. Keep the `${MAGICLANE_SECRET_KEY}` form.

For the HTTP server, the entry has the address and the header:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "magiclane-access-key": "${MCP_AUTH_TOKEN}"
      }
    }
  }
}
```

Set `MCP_AUTH_TOKEN` in your shell to the token the server was started with. A server started without a token, as the HTTP guide's first example is, takes the secret key instead: write `"${MAGICLANE_SECRET_KEY}"` as the header's value.

Never write a key itself into a `.mcp.json` that is committed.

## Checking the connection

Ask the agent to "List my Studio styles", or "Which offline map versions are there?" on a server with the offline maps tools alone. With every toolset and both sets of keys, a client lists 20 tools on the local server and 19 over HTTP.

When a setting has a problem, the stdio server starts with only the `configuration_status` tool, which names the problem, as do its instructions and the client's MCP log: a `MAGICLANE_SECRET_KEY` that is missing or does not start with `mlsk_`, a toolset name `MAGICLANE_TOOLSETS` does not know, only one of the two offline maps variables set, or a `MAGICLANE_FILES_DIR` that names no folder. The HTTP server stops at startup with the same message. The errors the tools answer with are explained in the [README](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/README.md#troubleshooting).
