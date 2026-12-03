# VS Code Setup Guide

This guide configures the Magic Lane MCP DevKit Server with GitHub Copilot in Visual Studio Code, so the agent can work on your Magic Lane Studio styles, your portal projects and API keys, and offline maps.

## Prerequisites

- Visual Studio Code with [GitHub Copilot](https://github.com/features/copilot) and agent mode enabled
- Node.js 22.12+
- A Magic Lane secret key (`mlsk_...`) from the [developer portal](https://developer.magiclane.com/api/dashboard), under **CLI & Access**, with the levels for the tools you use: `Studio` for the style tools, `Projects` and `API keys` for the project tools
- For the offline maps tools only: an application's API token and its secret (`MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`), from Magic Lane support ([Contact us](https://www.magiclane.com/web/contact))

## Configuration

VS Code reads MCP servers from `.vscode/mcp.json` in the workspace, or from your user `mcp.json` (command palette: "MCP: Open User Configuration"; "MCP: Add Server" writes the entry for you). Choose one of the options below. In each, an input keeps the key out of the file: VS Code asks for it the first time the server starts and stores it securely.

### Option A: npm package

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "Magic Lane secret key (mlsk_...)",
      "password": true
    }
  ],
  "servers": {
    "magiclane-devkit": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${input:magiclane-access-key}"
      }
    }
  }
}
```

### Option B: local build

Run `npm install` and `npm run build` in a clone of this repository. With the clone open as the workspace:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "Magic Lane secret key (mlsk_...)",
      "password": true
    }
  ],
  "servers": {
    "magiclane-devkit": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/dist/devkit-server.esm.js"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${input:magiclane-access-key}"
      }
    }
  }
}
```

From another workspace, write the absolute path to `dist/devkit-server.esm.js` instead.

### Option C: Docker

Build the image once with `docker build -t magiclane-mcp-devkit .`. Each `-e NAME` passes the variable of that name from `env` into the container:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "Magic Lane secret key (mlsk_...)",
      "password": true
    }
  ],
  "servers": {
    "magiclane-devkit": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MAGICLANE_SECRET_KEY", "magiclane-mcp-devkit"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${input:magiclane-access-key}"
      }
    }
  }
}
```

Without a mount, the file tools read and write inside the container: a relative path is refused for a save, because the container's working folder, `/app`, belongs to root, and a file saved elsewhere (under `/tmp` or `/home/node`) is gone when the container is removed. To work on files of your workspace, mount the folder that holds them (`"-v", "${workspaceFolder}/styles:/work"`, a folder that exists) and use paths under `/work`. Mount that folder, not the whole workspace: the server then reads and writes nothing else of it. If you set `MAGICLANE_FILES_DIR` with Docker, name the folder inside the container (`/work`), not a path on your computer: the container does not have that path, and when the folder it names is not there, the server offers only `configuration_status`, which says so.

### Option D: HTTP server

Start the DevKit HTTP server yourself (see the [HTTP Server Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/http-server-setup.md)) and give VS Code its address and access key. The secret key stays with the server:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "DevKit HTTP server access key (MCP_AUTH_TOKEN, or the secret key when the server has no token)",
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

Over HTTP the tools take no file paths: `download_offline_map` is left out, and `revealToken` and `tokenPath` are not offered.

### Environment variables

With options A, B and C, every setting goes in `env` (for Docker, also as an `-e NAME` in `args`). With option D they are set where the HTTP server is started.

| Variable                         | Required                | Default | Purpose                                                                |
| -------------------------------- | ----------------------- | ------- | ---------------------------------------------------------------------- |
| `MAGICLANE_SECRET_KEY`           | for styles and projects | -       | Secret key (`mlsk_...`) for the developer portal.                      |
| `MAGICLANE_OFFLINE_MAPS_API_KEY` | for offline maps        | -       | An application's API token for the Offline Maps API.                   |
| `MAGICLANE_OFFLINE_MAPS_SECRET`  | for offline maps        | -       | That application's secret. Set it together with the API token.         |
| `MAGICLANE_TOOLSETS`             | no                      | `all`   | Tool groups to offer: `styles`, `projects`, `offline_maps`, or `all`.  |
| `MAGICLANE_FILES_DIR`            | no                      | -       | The only folder the file tools may use; must exist. Unset: any path.   |
| `HTTP_TIMEOUT_SECONDS`           | no                      | `30`    | Timeout for one outgoing request, in seconds; at most 50 is used.      |
| `VERBOSE`                        | no                      | `false` | `true` prints info and debug logs to stderr (the server's output log). |

An entry with every variable set, one input per key:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "magiclane-access-key",
      "description": "Magic Lane secret key (mlsk_...)",
      "password": true
    },
    {
      "type": "promptString",
      "id": "magiclane-offline-maps-api-key",
      "description": "Offline maps: the application's API token",
      "password": true
    },
    {
      "type": "promptString",
      "id": "magiclane-offline-maps-secret",
      "description": "Offline maps: the application's secret",
      "password": true
    }
  ],
  "servers": {
    "magiclane-devkit": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${input:magiclane-access-key}",
        "MAGICLANE_OFFLINE_MAPS_API_KEY": "${input:magiclane-offline-maps-api-key}",
        "MAGICLANE_OFFLINE_MAPS_SECRET": "${input:magiclane-offline-maps-secret}",
        "MAGICLANE_TOOLSETS": "all",
        "MAGICLANE_FILES_DIR": "${workspaceFolder}/magiclane",
        "HTTP_TIMEOUT_SECONDS": "30",
        "VERBOSE": "false"
      }
    }
  }
}
```

`MAGICLANE_FILES_DIR` names a `magiclane` folder of the workspace here, not the workspace itself, so the file tools (style files, key files, offline maps) cannot replace the project's own files. Create the folder first: when it is missing, the server offers no tools and says so. Keep it out of version control if you save API keys there.

### Choosing the tools

Offer only the groups you use: fewer tools leave the model more room, and VS Code limits how many tools one chat request can carry. `MAGICLANE_TOOLSETS` takes one name or several separated by commas:

| `MAGICLANE_TOOLSETS` | Tools                          | Keys needed                                                       |
| -------------------- | ------------------------------ | ----------------------------------------------------------------- |
| `styles`             | 9 style tools                  | `MAGICLANE_SECRET_KEY`                                            |
| `projects`           | 8 project and API key tools    | `MAGICLANE_SECRET_KEY`                                            |
| `offline_maps`       | 3 offline maps tools           | `MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET` |
| `styles,projects`    | 17 tools                       | `MAGICLANE_SECRET_KEY`                                            |
| `all` (or not set)   | every group whose keys are set | the keys of the groups you want                                   |

Offline maps alone need no secret key: set `"MAGICLANE_TOOLSETS": "offline_maps"` with the two offline maps variables and leave `MAGICLANE_SECRET_KEY` out.

### Other ways to pass the keys

- **An env file:** add `"envFile": "${userHome}/.config/magiclane-devkit.env"` to a stdio entry and leave the keys out of `env`. Use a file that holds only this server's variables, readable only by you. Do not point it at your project's own `.env`: that file was written for another program, and every variable in it would reach this server too. A setting such as `NODE_TLS_REJECT_UNAUTHORIZED=0` there would turn off the certificate check on the requests that carry your secret key.
- **Your own environment:** `"MAGICLANE_SECRET_KEY": "${env:MAGICLANE_SECRET_KEY}"` takes the value from the environment VS Code was started in.

Do not write a key itself into a `.vscode/mcp.json` that is committed.

### Starting the server

Start the server from the MCP view or the "MCP: List Servers" command, then open Copilot Chat in agent mode; the tools are listed under the tools picker. "MCP: List Servers" → the server → "Show Output" shows its log, and after a change to `mcp.json` restart it from the same menu.

## Working on style files

A good loop inside VS Code:

1. `get_style` with `includeData: false` to note the current `version`.
2. `download_style` with `format: json` and a `path` inside the workspace, to get the current document on disk. The file is created new; to download over one that is already there, add `overwrite: true`.
3. Edit the JSON.
4. `validate_style` with the file `path` to see every schema problem with its JSON path.
5. `update_style` with the file `path` and the `version` from step 1 as `baseVersion`.

Step 5 is refused with a `conflict` if the style was saved in Studio after step 1, so a save made while you edit is not overwritten; read again and resend. This holds only for a version read before the download: one read after the edit would already include the Studio save, and step 5 would overwrite it.

## Trying the other tools

- "List my portal projects and the API keys of Fleet tracker."
- "Create a key Web staging for my Fleet tracker project and save it to `fleet-staging.txt`."
- "List the offline maps of the Netherlands in the latest map version and download them into `maps/`."

The paths are relative: with the configuration above they land in the `magiclane` folder of the workspace.

The write tools need the right levels on the secret key: with a `Studio: Read` key, `create_style`, `update_style` and `edit_style_details` answer with `insufficient_scope`, and the same holds for the project and API key writes.

## Troubleshooting

- **The server offers only `configuration_status`** - a setting has a problem; that tool and "MCP: List Servers" → the server → "Show Output" name it: a `MAGICLANE_SECRET_KEY` that is missing or does not start with `mlsk_`, a toolset name `MAGICLANE_TOOLSETS` does not know, only one of the two offline maps variables set, or a `MAGICLANE_FILES_DIR` that names no folder.
- **No offline maps tools** - set both `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET`; with Docker, also name each as `"-e", "NAME"` in `args`. Over HTTP, `download_offline_map` is never offered.
- **`key_invalid` / `key_expired`** - the secret key is unknown, revoked or expired. Do not keep retrying: the portal counts requests with a bad key and, past its limit, answers them with `too_many_failed_attempts` for a while. A valid key is never refused by that limit, so the fix is the key.
- **`insufficient_scope`** - the secret key lacks the level the tool needs; the message names it. Add it to the key in the portal.
- **`conflict`** - the style was saved in Studio since the agent read it. Ask it to read the style again before saving.
- Set `VERBOSE` to `true` in `env` to see a line for every tool call and its result in the server's output.

More errors are explained in the [README](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/README.md#troubleshooting).
