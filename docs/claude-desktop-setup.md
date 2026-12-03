# Claude Desktop Setup Guide

This guide configures the Magic Lane MCP DevKit Server with Claude Desktop so Claude can read and save your Magic Lane Studio styles, manage your portal projects and API keys, and find and download offline maps.

There are two ways: install the [extension](#the-extension), which asks for the keys in Claude Desktop's settings, or add the server to Claude Desktop's [configuration file](#configuration) (npm, a local build or Docker).

## Prerequisites

- [Claude Desktop](https://claude.ai/download) installed
- For options A and B: Node.js 22.12+ (`node --version`)
- A Magic Lane secret key, created in the [developer portal](https://developer.magiclane.com/api/dashboard) under **CLI & Access**. It starts with `mlsk_`. Choose `Studio: Read & write` if Claude should be able to create and save styles, `Studio: Read` for read-only use. For the project tools add `Projects` and `API keys` access the same way (`Read`, or `Read & write` to create and change).
- For the offline maps tools only: an application's API token and its secret (`MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`), from Magic Lane support ([Contact us](https://www.magiclane.com/web/contact)). A server that offers the offline maps tools alone needs no secret key.

## The extension

The extension (`.mcpb`) is one file for Windows, macOS and Linux. It needs no configuration file, and no Node.js of your own: Claude Desktop runs extensions with its built-in Node.js.

1. Download `magiclane-mcp-devkit-<version>.mcpb` from the [latest release](https://github.com/magiclane/magiclane-mcp-devkit-server/releases/latest).
2. **Double-click the file.** Claude Desktop opens it and shows the extension: click **Install**.
3. Fill in the settings Claude Desktop asks for, then enable the extension.

If double-clicking does not open Claude Desktop, install the file from the app's extension settings instead; where they are depends on your version of the app (see [Anthropic's guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)). On a Team or Enterprise plan, your organization's Owners decide whether extensions can be installed and which ones: if the install is refused, ask an Owner.

| Setting                 | Fill in                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Magic Lane secret key   | Your secret key (`mlsk_...`), for the style and project tools. Leave it empty to use the offline maps tools alone.      |
| Toolsets                | `all` (the default), or the groups to offer, separated by commas: `styles`, `projects`, `offline_maps`.                 |
| Offline maps API token  | Optional: an application's API token, for the offline maps tools. Set it together with its secret.                      |
| Offline maps API secret | Optional: that application's secret.                                                                                    |
| Folder for files        | The one folder the file tools may read and write in. Your Documents folder unless you choose another; clear it for any. |

The settings set the [environment variables](#environment-variables) of the server: `MAGICLANE_SECRET_KEY`, `MAGICLANE_TOOLSETS`, `MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET` and `MAGICLANE_FILES_DIR`. A relative path in a prompt (`styles/night.style`) lands in the **Folder for files**, and a path outside it is refused. The server creates the Documents folder when it is missing; a folder you choose must exist, or the server offers no tools and says so. To change a setting later, open the extension in Claude Desktop's settings, then turn it off and on. To update, double-click the `.mcpb` of the new release.

## Building locally (optional)

```bash
npm install
npm run build
which node   # macOS/Linux - note the absolute path
where node   # Windows
```

The build creates `dist/devkit-server.esm.js`.

## Configuration

Open the Claude Desktop configuration file (Settings → Developer → Local MCP servers → Edit Config), or edit it directly:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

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

### Option C: Docker

```bash
docker build -t magiclane-mcp-devkit .
```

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

The image needs no Node.js on your computer: it runs the server on Node 22, as the unprivileged `node` user (uid 1000).

- **Variables:** a variable reaches the container only when `args` names it. For each optional variable below, add `"-e", "NAME"` before the image name, besides setting it in `env`.
- **Files:** the container sees no file of your computer. Without a mounted folder, a save to a relative path is refused, because the container's working folder, `/app`, belongs to root, and a file saved elsewhere in the container (under `/tmp` or `/home/node`) is gone when the container is removed, which `--rm` does when it stops. For the tools that read or save a file, mount a folder before the image name, for example `"-v", "/path/on/your/computer:/data"`, and give paths under `/data`. On Linux, uid 1000 must be able to write to that folder.
- **`MAGICLANE_FILES_DIR`:** with Docker, name the folder inside the container (`/data`), not a path on your computer. The container does not have that path, and when the folder it names is not there, the server offers only `configuration_status`, which says so.

### Environment variables

Every setting goes in `env` (for Docker, also as an `-e NAME` in `args`).

| Variable                         | Required                | Default | Purpose                                                                 |
| -------------------------------- | ----------------------- | ------- | ----------------------------------------------------------------------- |
| `MAGICLANE_SECRET_KEY`           | for styles and projects | -       | Secret key (`mlsk_...`) for the developer portal.                       |
| `MAGICLANE_OFFLINE_MAPS_API_KEY` | for offline maps        | -       | An application's API token for the Offline Maps API.                    |
| `MAGICLANE_OFFLINE_MAPS_SECRET`  | for offline maps        | -       | That application's secret. Set it together with the API token.          |
| `MAGICLANE_TOOLSETS`             | no                      | `all`   | Tool groups to offer: `styles`, `projects`, `offline_maps`, or `all`.   |
| `MAGICLANE_FILES_DIR`            | no                      | -       | The only folder the file tools may use; must exist. Unset: any path.    |
| `HTTP_TIMEOUT_SECONDS`           | no                      | `30`    | Timeout for one outgoing request, in seconds; at most 50 is used.       |
| `VERBOSE`                        | no                      | `false` | `true` prints info and debug logs to stderr (Claude Desktop's MCP log). |

The Styles Access API base URL is built in (`STYLES_API.BASE_URL` in `src/config/constants.ts`), not an environment variable.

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
        "MAGICLANE_FILES_DIR": "/absolute/path/to/magiclane-files",
        "HTTP_TIMEOUT_SECONDS": "30",
        "VERBOSE": "false"
      }
    }
  }
}
```

`MAGICLANE_FILES_DIR` names the one folder the file tools (style files, key files, offline maps) may read and write in; a relative path in a tool call is taken from it. Write it as an absolute path, on Windows with forward slashes or doubled backslashes (`C:/Users/<you>/Documents/magiclane`). Create the folder first: when it is missing, the server offers no tools and says so.

### Choosing the tools

Offer only the groups you use: fewer tools leave the model more room. `MAGICLANE_TOOLSETS` takes one name or several separated by commas:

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

### Keeping the keys safe

`claude_desktop_config.json` holds the keys as plain text. Treat the file as a secret: do not share it, commit it or copy it into a bug report, and remove the keys before you show it to anyone. A key that may have been seen is replaced in the developer portal, under **CLI & Access**.

### Starting the server

Restart Claude Desktop. The tools appear under the server's tool list:

- **Styles (9):** `list_styles`, `list_templates`, `get_style`, `download_style`, `create_style`, `update_style`, `edit_style_details`, `validate_style`, `get_style_reference`.
- **Projects and API keys (8):** `list_projects`, `get_project`, `create_project`, `update_project`, `list_api_keys`, `get_api_key`, `create_api_key`, `rename_api_key`.
- **Offline maps (3):** `list_offline_map_versions`, `list_offline_maps`, `download_offline_map`, only with `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET` set.

`MAGICLANE_TOOLSETS` narrows the list to the groups it names.

## Trying it out

- "List my Studio styles."
- "Which templates can I start a new style from?"
- "Create a style called Night mode from the Basic 1 Modern template and tag it night."
- "Read the Night mode style, make the water darker, validate it and save it."
- "Download the Night mode style as a .style file to styles/night.style."
- "List my portal projects."
- "Create a project Fleet tracker for https://fleet.example.com and an API key Production for it, saved to keys/production.txt."
- "List the offline maps of Europe in the latest map version, with their sizes."
- "Download the world basemap and the Netherlands map of version 7.546 to maps/."

The paths in these prompts are relative: the server takes them from the `MAGICLANE_FILES_DIR` folder, which the extension sets to the **Folder for files** (your Documents folder by default). Without that variable, name the whole path (`/Users/<you>/maps/`, `C:/Users/<you>/maps/`): the server refuses a path that starts with `~/` (or `~user/`).

## Troubleshooting

- **Claude says the server is running without its tools, or offers only `configuration_status`** - a setting has a problem, and the message names it. Ask Claude what is wrong, or call `configuration_status`.
  - **It names MAGICLANE_SECRET_KEY** - the key is missing or does not start with `mlsk_`. Create one under **CLI & Access** in the portal, with the levels for the tools you use. If the extension's settings already show a key, paste it again and turn the extension off and on: a key that shows there is not always one the extension receives.
  - **It names another variable** - a toolset name `MAGICLANE_TOOLSETS` does not know, only one of the two offline maps variables set, or a `MAGICLANE_FILES_DIR` that names no folder. The message says which.
- **Server does not start** - check that Node.js is 22.12 or newer (configuration file only: the extension uses Claude Desktop's own). Versions up to 1.0.0 stopped at startup on a setting problem instead, and Claude Desktop showed only that the server could not start.
- **No offline maps tools** - set both `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET`; with Docker, also name each as `"-e", "NAME"` in `args`.
- **`key_invalid`** - the key is unknown or revoked; an expired key answers **`key_expired`**. Do not keep retrying: the portal counts requests with a bad key and, past its limit, answers them with `too_many_failed_attempts` for a while. A valid key is never refused by that limit, so the fix is the key.
- **`insufficient_scope`** - the secret key lacks the level the tool needs; the message names it (for example `Studio: Read & write` or `API keys: Read & write`). Add it to the key in the portal.
- **"The styles service is unavailable (HTTP …, non-JSON response)"** - the portal answered with a web page instead of the API, with 502 or 503: it is down or being updated. Try again later.
- **"The request was refused (HTTP …) by a web server or proxy in front of the portal"** - a server between you and the portal turned the request away with a web page; nothing was changed. With 413 the style is larger than that server accepts. With 404 the built-in base URL (`STYLES_API.BASE_URL`, `https://developer.magiclane.com/apib/external/v1`) does not serve the API.
- **`conflict`** - the style was saved in Studio since Claude read it. Ask Claude to read it again before saving.
- Set `VERBOSE=true` in `env` and check Claude Desktop's MCP logs: every tool call is logged (`Tool call: list_styles limit=50`, then `Tool done: list_styles ok in 312 ms`), along with request ids to quote to support.
