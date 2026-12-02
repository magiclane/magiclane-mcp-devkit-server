# Android Studio Setup Guide

Gemini in Android Studio connects to MCP servers over HTTP only: it cannot start a local (stdio) server the way Claude Desktop, Grok Build or VS Code do. So you run the DevKit **HTTP server** on your computer and point Android Studio at it.

## Prerequisites

- [Android Studio](https://developer.android.com/studio) with Gemini enabled, in a version that has **Settings → Tools → AI → MCP Servers**
- Node.js 22.12+
- A Magic Lane secret key (`mlsk_...`) from the [developer portal](https://developer.magiclane.com/api/dashboard), under **CLI & Access**, with the levels for the tools you use: `Studio` for the style tools, `Projects` and `API keys` for the project tools
- For the offline maps tools: an application's API token and its secret (`MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`), from Magic Lane support ([Contact us](https://www.magiclane.com/web/contact))

## 1. Make an access token

Android Studio must send a key with every request. Give it a token of its own, so the secret key stays out of Android Studio's settings:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Keep the output: it is `MCP_AUTH_TOKEN` below.

## 2. Start the HTTP server

The server reads its settings from environment variables, not from a `.env` file. Leave this terminal open while you use the tools.

macOS / Linux:

```bash
export MAGICLANE_SECRET_KEY="mlsk_..."
export MCP_AUTH_TOKEN="<the token from step 1>"
npx -y -p @magiclane/mcp-devkit-server magiclane-devkit-mcp-http
```

Windows (PowerShell):

```powershell
$env:MAGICLANE_SECRET_KEY = "mlsk_..."
$env:MCP_AUTH_TOKEN = "<the token from step 1>"
npx -y -p @magiclane/mcp-devkit-server magiclane-devkit-mcp-http
```

The server listens on `http://127.0.0.1:3000/mcp`, on this computer only. Check it with `curl http://127.0.0.1:3000/health`.

Optional variables, set the same way before starting:

- `MAGICLANE_TOOLSETS`: `styles`, `projects`, `offline_maps`, or several separated by commas (default `all`). Fewer tools leave the model more room.
- `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET`: both, for the offline maps tools.
- `MCP_PORT`: another port than `3000`; change the URL below to match.

From a clone of this repository, use `npm run build` and then `npm run start:http` instead of `npx`. All server settings are listed in the [HTTP server setup](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/docs/http-server-setup.md).

## 3. Add the server in Android Studio

1. Open **File → Settings → Tools → AI → MCP Servers** (on macOS: **Android Studio → Settings → Tools → AI → MCP Servers**).
2. Click **Add via JSON** and enter:

```json
{
  "mcpServers": {
    "magiclane-devkit": {
      "httpUrl": "http://127.0.0.1:3000/mcp",
      "headers": {
        "magiclane-access-key": "<the token from step 1>"
      }
    }
  }
}
```

3. Click **OK**. Android Studio reports "Successfully connected to MCP server" or an error.

Android Studio keeps this in the `mcp.json` file of its configuration directory. To turn the server off without removing it, add `"enabled": false` to its entry.

## 4. Check the tools

In the Gemini chat, type `/mcp` to list the tools Gemini can use. With every toolset and the offline maps keys set there are 19: all of them but `download_offline_map`, which the HTTP server does not offer.

Typical prompts:

- "List my Studio styles."
- "Validate the style JSON in `app/src/main/assets/night.json` and tell me what is wrong."
- "Read my style 3f1c9a2e-… and save a copy named Night mode v2 with darker water."
- "List the API keys of my project Delivery app."
- "Which offline map versions can an SDK with capability 15 use?"

## What differs from the other clients

- **No file paths.** Over HTTP the server cannot read or write files on your computer, so the tools take and return style JSON inline. Gemini can read a file from your project and pass its contents, or write a result into the project itself. `download_style` returns a compiled `.style` file only up to 2 MiB; for larger ones, or for offline map downloads, use a client that runs the local server (Claude Desktop, Grok Build, VS Code).
- **No MCP resources.** Android Studio uses only tools. The style reference is still there through the `get_style_reference` tool.
- **Write tools need the right levels.** With a `Studio: Read` key, `create_style`, `update_style` and `edit_style_details` answer with `insufficient_scope`; the same holds for the project and API key writes.

## Troubleshooting

- **Cannot connect:** check that the server terminal is still running and that `curl http://127.0.0.1:3000/health` answers.
- **401:** the `magiclane-access-key` header does not match `MCP_AUTH_TOKEN`. Restarting the server with a new token means changing the header too.
- **No offline maps tools:** set both `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET` before starting the server.
- **Server stops at start:** read its message; a token shorter than 32 characters, or with fewer than 8 different characters, or a toolset name it does not know, stops it.
