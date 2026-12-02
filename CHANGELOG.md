# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-02

### Added

- First release of the **Magic Lane MCP DevKit Server**, for Node.js 22.12 or newer: 20 tools in three toolsets, chosen with `MAGICLANE_TOOLSETS` (`styles`, `projects`, `offline_maps`, or `all`, the default)
- Style tools: list, read, create, save, validate and download Magic Lane Studio styles, and edit their details. A save never overwrites a change made in Studio in between. `validate_style` checks a style on your computer and lists what to fix before saving
- Projects and API keys tools: list, read, create and update projects, and list, read, create and rename their API keys (at most 2 per project). Keys are masked in results; the local server can show a full key or save it to a file only you can read
- Offline maps tools: browse the catalog of a map version and download map files, with resume, progress and checksum verification. They use their own API token and secret, and work without the secret key
- Reliable writes: a create is never sent twice, and when an answer is lost the tool checks your account and tells you what happened
- Safe by default: keys come from the environment only and never appear in answers or logs, no file is replaced without `overwrite: true`, and `MAGICLANE_FILES_DIR` can keep every file the tools write inside one folder
- stdio and Streamable HTTP transports. The HTTP server takes a client token (`MCP_AUTH_TOKEN`) so clients never hold the secret key, and without one answers only requests from your own computer
- A Claude Desktop extension (`.mcpb`), attached to each GitHub release: it asks for the keys, the toolsets and a folder for files, your Documents folder unless you choose another

[1.0.0]: https://github.com/magiclane/magiclane-mcp-devkit-server/releases/tag/v1.0.0
