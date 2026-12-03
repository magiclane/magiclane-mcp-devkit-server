# Grok Build Setup Guide

This guide configures the Magic Lane MCP DevKit Server with Grok Build, the editor formerly called Cursor, so its agent can work on your Magic Lane Studio styles, your portal projects and API keys, and offline maps.

## Prerequisites

- [Grok Build](https://grok.com/product/build) installed (the desktop app, formerly Cursor)
- Node.js 22.12+
- A Magic Lane secret key (`mlsk_...`) from the [developer portal](https://developer.magiclane.com/api/dashboard), under **CLI & Access**, with the levels for the tools you use: `Studio` for the style tools, `Projects` and `API keys` for the project tools
- For the offline maps tools only: an application's API token and its secret (`MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`), from Magic Lane support ([Contact us](https://www.magiclane.com/web/contact))

## Configuration

Grok Build reads MCP servers from `.cursor/mcp.json` in the project (project-wide) or `~/.cursor/mcp.json` (global, on Windows `C:\Users\<you>\.cursor\mcp.json`): the files kept their Cursor names. When both name `magiclane-devkit`, the project's entry wins. Choose one of the options below, save the file and restart Grok Build. **Customize → MCPs**, in the sidebar of the Agents Window, shows the server and turns it on or off. The Grok Build terminal tool reads the same files, below its own `~/.grok/config.toml`.

### Option A: npm package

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

### Option B: local build

Run `npm install` and `npm run build` in a clone of this repository, then point Grok Build at the built file:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "node",
      "args": ["/absolute/path/to/magiclane-mcp-devkit-server/dist/devkit-server.esm.js"],
      "env": {
        "MAGICLANE_SECRET_KEY": "mlsk_..."
      }
    }
  }
}
```

On Windows write the path with forward slashes or doubled backslashes (`C:/mcp/magiclane-mcp-devkit-server/dist/devkit-server.esm.js`).

### Option C: Docker

Build the image once with `docker build -t magiclane-mcp-devkit .`. Each `-e NAME` passes the variable of that name from `env` into the container:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MAGICLANE_SECRET_KEY", "magiclane-mcp-devkit"],
      "env": {
        "MAGICLANE_SECRET_KEY": "mlsk_..."
      }
    }
  }
}
```

Without a mount, the file tools read and write inside the container: a relative path is refused for a save, because the container's working folder, `/app`, belongs to root, and a file saved elsewhere (under `/tmp` or `/home/node`) is gone when the container is removed. To work on files of your project, mount the folder that holds them (`"-v", "/path/to/project/styles:/work"`, a folder that exists) and use paths under `/work`. Mount that folder, not the whole project: the server then reads and writes nothing else of it. If you set `MAGICLANE_FILES_DIR` with Docker, name the folder inside the container (`/work`), not a path on your computer: the container does not have that path, and when the folder it names is not there, the server offers only `configuration_status`, which says so.

### Option D: HTTP server

Start the DevKit HTTP server yourself (see the [HTTP Server Setup Guide](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/http-server-setup.md)) and give Grok Build its address and access key. The secret key stays with the server:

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

`${env:MCP_AUTH_TOKEN}` takes the key from the environment Grok Build was started in, so it is not written into the file; when the server has no token, name the variable that holds the secret key instead. Never write a key itself into a `.cursor/mcp.json` of a project that is committed.

Over HTTP the tools take no file paths: `download_offline_map` is left out, and `revealToken` and `tokenPath` are not offered.

### Environment variables

With options A, B and C, every setting goes in `env` (for Docker, also as an `-e NAME` in `args`). With option D they are set where the HTTP server is started.

| Variable                         | Required                | Default | Purpose                                                               |
| -------------------------------- | ----------------------- | ------- | --------------------------------------------------------------------- |
| `MAGICLANE_SECRET_KEY`           | for styles and projects | -       | Secret key (`mlsk_...`) for the developer portal.                     |
| `MAGICLANE_OFFLINE_MAPS_API_KEY` | for offline maps        | -       | An application's API token for the Offline Maps API.                  |
| `MAGICLANE_OFFLINE_MAPS_SECRET`  | for offline maps        | -       | That application's secret. Set it together with the API token.        |
| `MAGICLANE_TOOLSETS`             | no                      | `all`   | Tool groups to offer: `styles`, `projects`, `offline_maps`, or `all`. |
| `MAGICLANE_FILES_DIR`            | no                      | -       | The only folder the file tools may use; must exist. Unset: any path.  |
| `HTTP_TIMEOUT_SECONDS`           | no                      | `30`    | Timeout for one outgoing request, in seconds; at most 50 is used.     |
| `VERBOSE`                        | no                      | `false` | `true` prints info and debug logs to stderr (Grok Build's MCP Logs).  |

An entry with every variable set:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "mlsk_...",
        "MAGICLANE_OFFLINE_MAPS_API_KEY": "your_token",
        "MAGICLANE_OFFLINE_MAPS_SECRET": "your_secret",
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

Every tool takes room in the model's context, so offer only the groups you use. `MAGICLANE_TOOLSETS` takes one name or several separated by commas:

| `MAGICLANE_TOOLSETS` | Tools                          | Keys needed                                                       |
| -------------------- | ------------------------------ | ----------------------------------------------------------------- |
| `styles`             | 9 style tools                  | `MAGICLANE_SECRET_KEY`                                            |
| `projects`           | 8 project and API key tools    | `MAGICLANE_SECRET_KEY`                                            |
| `offline_maps`       | 3 offline maps tools           | `MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET` |
| `styles,projects`    | 17 tools                       | `MAGICLANE_SECRET_KEY`                                            |
| `all` (or not set)   | every group whose keys are set | the keys of the groups you want                                   |

Offline maps alone need no secret key:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_TOOLSETS": "offline_maps",
        "MAGICLANE_OFFLINE_MAPS_API_KEY": "your_token",
        "MAGICLANE_OFFLINE_MAPS_SECRET": "your_secret"
      }
    }
  }
}
```

### Keeping the keys out of the file

Do not commit a project-level `mcp.json` that contains a key. Either keep the entry in the global file, or let Grok Build fill the value in from a variable of your own environment with `${env:NAME}`:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "@magiclane/mcp-devkit-server", "magiclane-devkit-mcp"],
      "env": {
        "MAGICLANE_SECRET_KEY": "${env:MAGICLANE_SECRET_KEY}"
      }
    }
  }
}
```

Grok Build also expands `${workspaceFolder}` and `${userHome}`, in `command`, `args`, `env`, `url` and `headers`. Set the variable before starting Grok Build, and restart it after changing it.

![The Magic Lane DevKit server's tools and resources in the MCP settings, as Cursor showed them before it became Grok Build](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/images/cursor-setup.png?raw=true)

## Using the tools

Once the server is on under **Customize → MCPs**, the agent picks up its tools; the tools list at the top of the chat panel turns each one on or off. Typical prompts:

- "Validate the style file in `styles/night.json` and tell me what is wrong."
- "Read my style 3f1c9a2e-… and save a copy named Night mode v2 with darker water."
- "Download the .style file of my style into `assets/`."
- "List my portal projects and the API keys of Fleet tracker."
- "Create a key Web staging for my Fleet tracker project and save it to `keys/fleet-staging.txt`."
- "List the offline maps of the Netherlands in the latest map version and download them into `maps/`."

The agent needs a `Studio: Read & write` key for `create_style`, `update_style` and `edit_style_details`; with a `Studio: Read` key those tools answer with `insufficient_scope`. The same holds for the project and API key writes, with the `Projects` and `API keys` levels.

## Troubleshooting

- **The server shows an error under Customize → MCPs** - open the Output panel (`Ctrl+Shift+U`, on macOS `Cmd+Shift+U`) and choose **MCP Logs**; when a setting has a problem, the server starts with only the `configuration_status` tool, and the log and that tool name the problem: a `MAGICLANE_SECRET_KEY` that is missing or does not start with `mlsk_`, a toolset name `MAGICLANE_TOOLSETS` does not know, only one of the two offline maps variables set, or a `MAGICLANE_FILES_DIR` that names no folder.
- **No offline maps tools** - set both `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET`; with Docker, also name each as `"-e", "NAME"` in `args`. Over HTTP, `download_offline_map` is never offered.
- **A `${env:NAME}` value is empty** - the variable must be set in the environment Grok Build was started in; restart Grok Build after setting it.
- **`key_invalid` / `key_expired`** - the secret key is unknown, revoked or expired. Do not keep retrying: the portal counts requests with a bad key and, past its limit, answers them with `too_many_failed_attempts` for a while. A valid key is never refused by that limit, so the fix is the key.
- **`insufficient_scope`** - the secret key lacks the level the tool needs; the message names it. Add it to the key in the portal.
- **`conflict`** - the style was saved in Studio since the agent read it. Ask it to read the style again before saving.
- Set `VERBOSE` to `true` in `env` to see a line for every tool call and its result in the MCP Logs.

More errors are explained in the [README](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/README.md#troubleshooting).
