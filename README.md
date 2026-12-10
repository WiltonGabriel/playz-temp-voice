# playz-temp-voice

[![CI](https://github.com/WiltonGabriel/playz-temp-voice/actions/workflows/ci.yml/badge.svg)](https://github.com/WiltonGabriel/playz-temp-voice/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2.svg)](https://discord.js.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED.svg)](Dockerfile)

Lightweight, self-hosted Discord bot for **temporary voice channels (Join-to-Create)** with per-room music bot access control, user preferences, SQLite persistence, and zero privileged gateway intents.

---

## Features

* **Automatic Room Lifecycle:** Creates a voice channel on join, moves the user in, assigns room ownership, and deletes the channel automatically when the last human leaves (ignoring connected bots).
* **Anti-Duplication & Cooldown:** Moves a user back to their existing room if they already own one, with a per-user creation cooldown.
* **Granular Music Bot Control:** Room owners can choose **which specific music bots** are allowed or blocked inside their room (`Allow all`, `Block all`, or individual selection), disconnecting blocked bots immediately.
* **Music Bot Auto-Deafen:** Automatically server-deafens configured music bots when they join a voice channel.
* **Saved User Preferences:** Remembers each user's last room name and user limit in SQLite and reapplies them on future rooms.
* **Safe Ownership & Anti-Abuse:** Room owners only receive `ViewChannel`, `Connect`, and `Speak` natively (never `MoveMembers` or `ManageChannels`). All actions go through the in-channel control panel, with safe handling for closed servers using a base member role and automatic ownership transfer when the owner leaves.
* **Interactive `/setup` Wizard:** Configure trigger channels, music bots, base roles, and room prefixes directly inside Discord with automatic permission and hierarchy diagnostics.
* **Restart Resilient:** Persists active rooms, panel message IDs, guild configurations, and user preferences in Node's native `node:sqlite` (WAL mode) and reconciles rooms on startup.

---

## Architecture

```text
src/
├── store.ts   # Native SQLite persistence (guild_configs, temp_rooms, user_prefs)
├── panel.ts   # Pure validation policies, rate-limit tracking, and Discord UI builders
├── rooms.ts   # Voice state lifecycle, live control panel, music selector, reconciliation
└── index.ts   # Gateway client (2 intents), slash commands (/setup, /status), shutdown
```

* **Runtime dependencies:** `discord.js` and `dotenv` only.
* **Gateway intents:** `Guilds` and `GuildVoiceStates` (no privileged intents required).

---

## Prerequisites

* **Docker & Docker Compose** (recommended), or **Node.js >= 22.5** for local execution.
* A Discord Bot application created in the [Discord Developer Portal](https://discord.com/developers/applications).

---

## Discord Bot Setup

1. Create a new application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Under **Bot**, generate and copy your **Bot Token** (no privileged intents are needed).
3. Under **OAuth2 → URL Generator**, select scopes `bot` and `applications.commands`, and grant **only** these permissions (integer `296832016` — do **not** grant `Administrator`):

| Category | Permissions |
| :--- | :--- |
| **General** | `View Channels`, `Manage Channels`, `Manage Roles` *(required by Discord API to edit channel permission overwrites)* |
| **Text** | `Send Messages`, `Embed Links`, `Read Message History` |
| **Voice** | `Connect`, `Speak`, `Move Members`, `Deafen Members` |

4. Invite the bot to your server using the generated URL (or append `&permissions=296832016`), and place the bot role **below** staff/restricted roles and **above** regular member and music bot roles.

---

## Quick Start

### Docker (Recommended)

Use the prebuilt multi-arch image (`linux/amd64` and `linux/arm64`) from GitHub Container Registry, or build locally with `docker compose up -d --build`:

```bash
cp .env.example .env
# Edit .env and set BOT_TOKEN=your_token_here

# Prebuilt image:
docker run -d --name playz-temp-voice --restart unless-stopped \
  --env-file .env -v playz_data:/app/data \
  ghcr.io/wiltongabriel/playz-temp-voice:latest

# Or local build via Compose:
docker compose up -d --build
```

SQLite data is persisted automatically in `/app/data` (or the `playz_data` Docker volume).

### Local (Node.js >= 22)

```bash
cp .env.example .env
# Edit .env and set BOT_TOKEN=your_token_here

npm ci
npm run build
npm start
```

---

## Commands & Room Panel

### Admin Slash Commands

| Command | Description |
| :--- | :--- |
| `/setup` | Opens the interactive setup panel (pass `fixar_painel: true` to keep the panel visible inside a private staff channel). |
| `/status` | Displays the current guild configuration, active rooms count, and permission/hierarchy checks. |

*(Optional: you can also seed initial settings from a local `config.json` following `config.example.json` before running `/setup`.)*

### In-Channel Room Control Panel

| Control | Behavior |
| :--- | :--- |
| **Renomear** | Renames the voice channel (enforces Discord's 2-renames-per-10-minutes limit) and saves preference. |
| **Limite** | Sets participant limit (`0` = unlimited, up to `99`) and saves preference. |
| **Trancar / Abrir** | Toggles `Connect` on the configured base role (or `@everyone`), preserving closed-server visibility. |
| **Ocultar / Mostrar** | Toggles `ViewChannel` on the configured base role (or `@everyone`). |
| **Permitir** | Grants `ViewChannel`, `Connect`, and `Speak` to a specific user. |
| **Expulsar** | Denies `Connect` and disconnects a user inside the room (blocks self-kick and administrators). |
| **Transferir** | Transfers room ownership to another human member currently inside the room. |
| **🎵 Música** | Opens a per-bot selector to allow/block individual music bots (or bulk allow/block) inside the room. |

---

## Documentation

* [Setup Guide](docs/setup-guide.md) — Discord application creation, Docker/Portainer deployment, and `/setup` walkthrough
* [Architecture](docs/architecture.md) — Module design, room lifecycle diagrams, SQLite schema, and security model
* [Troubleshooting](docs/troubleshooting.md) — Solutions for permissions, closed servers, rate limits, and Docker volumes
* [Contributing](CONTRIBUTING.md) — Local development workflow and PR checklist
* [Security Policy](SECURITY.md) — Vulnerability reporting and self-hosting security practices

---

## Development & Testing

```bash
npm run dev     # Run in watch/dev mode via tsx
npm run build   # Type-check and compile TypeScript to dist/
npm test        # Run Vitest unit tests
```

---

## License

Released under the [MIT License](LICENSE).
