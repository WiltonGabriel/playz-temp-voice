# Architecture

`playz-temp-voice` is intentionally designed around four focused TypeScript modules, two Discord Gateway intents (`Guilds`, `GuildVoiceStates`), and Node.js native SQLite (`node:sqlite`), requiring no external database server or privileged intents.

## System Overview

```mermaid
flowchart LR
  Discord["Discord Gateway & REST API"] <--> Index["src/index.ts\nClient · Slash Commands · Setup"]
  Index --> Rooms["src/rooms.ts\nVoice Lifecycle · Interactions · Reconcile"]
  Rooms --> Panel["src/panel.ts\nPure Policies · Rate Limiter · UI Builders"]
  Index --> Store["src/store.ts\nNative node:sqlite (WAL)"]
  Rooms --> Store
```

## Module Responsibilities

| Module | Responsibility |
| :--- | :--- |
| `src/index.ts` | Bootstraps the Discord client, loads `.env` and optional `config.json` seed, registers `/setup` and `/status` commands, routes `/setup` interactive events, and handles graceful shutdown (`SIGINT`/`SIGTERM`). |
| `src/rooms.ts` | Handles `voiceStateUpdate`, `channelDelete`, room creation/cleanup, ownership auto-transfer, granular per-bot music access, music bot auto-deafen, and startup reconciliation. |
| `src/panel.ts` | Pure, unit-tested business rules (`formatRoomName`, `parseUserLimit`, `resolveToggleTargetId`, `RenameRateLimiter`, `canKickTarget`, `computeMusicBotDiff`, `checkMissingPermissions`) and Discord embed/component builders. |
| `src/store.ts` | Synchronous SQLite persistence (`node:sqlite` in WAL mode) with automatic column migration (`ensureColumn`). |

## Room Lifecycle

```mermaid
sequenceDiagram
  actor User
  participant Voice as Trigger Channel
  participant Bot as playz-temp-voice
  participant Room as Temporary Channel
  participant DB as SQLite Store

  User->>Voice: Joins trigger channel
  Bot->>DB: Check existing room & user_prefs
  Bot->>Room: Create channel + apply user/music overwrites
  Bot->>Room: Move User & post Control Panel
  Bot->>DB: Save temp_room + panelMessageId
  User->>Room: Interacts with panel (rename, lock, music, etc.)
  Bot->>DB: Update room state & user_prefs
  User->>Room: Leaves channel
  alt Humans remain and owner left
    Bot->>Room: Auto-transfer ownership to next human
    Bot->>DB: Update owner_id & refresh panel
  else No humans remain
    Bot->>Room: Disconnect music bots & delete channel
    Bot->>DB: Delete room record
  end
```

## Database Schema (`node:sqlite`)

* **`guild_configs`**: Stores per-guild trigger channel ID, optional `member_role_id`, optional `music_bot_role_id`, `music_bot_ids` (JSON array), `name_prefix`, and `updated_at`.
* **`temp_rooms`**: Tracks active `channel_id`, `guild_id`, `owner_id`, `panel_message_id`, `locked`, `hidden`, `music_allowed`, `blocked_music_bot_ids` (JSON array), and `created_at`.
* **`user_prefs`**: Stores per-user `(guild_id, user_id)` preferred `room_name` and `user_limit`.

## Security & Reliability Design

1. **Least-Privilege Bot Permissions**: Requires permission integer `296832016` — never `Administrator`.
2. **Closed-Server Safe Locking**: When `memberRoleId` is configured (servers where `@everyone` cannot see channels), `Trancar / Abrir` and `Ocultar / Mostrar` toggle only `memberRoleId` so `@everyone` stays denied.
3. **Member Overwrite Precedence**: Blocking an individual music bot edits a member-level `Connect: false` overwrite, overriding role-level grants while keeping other music bots allowed.
4. **Anti-Abuse Creator Permissions**: Room owners only receive `ViewChannel`, `Connect`, and `Speak` natively (never `MoveMembers` or `ManageChannels`).
5. **Discord Rate-Limit Guard**: `RenameRateLimiter` enforces Discord's 2-renames-per-10-minutes limit per channel before issuing API calls, and `deferUpdate()` is called prior to REST mutations to prevent 3-second interaction timeouts.
6. **Restart Reconciliation**: On startup, `reconcile()` checks stored rooms against live Discord state, deletes empty rooms, cleans orphaned rows, and transfers ownership if the owner is no longer present.
