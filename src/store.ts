import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface GuildConfig {
  guildId: string;
  joinToCreateChannelId: string;
  memberRoleId: string | null;
  musicBotRoleId: string | null;
  musicBotIds: string[];
  namePrefix: string;
  updatedAt: number;
}

export interface TempRoom {
  channelId: string;
  guildId: string;
  ownerId: string;
  panelMessageId: string | null;
  locked: boolean;
  hidden: boolean;
  musicAllowed: boolean;
  blockedMusicBotIds: string[];
  createdAt: number;
}

export interface UserPref {
  guildId: string;
  userId: string;
  roomName: string | null;
  userLimit: number | null;
}

export type TempRoomPatch = Partial<
  Pick<TempRoom, 'ownerId' | 'panelMessageId' | 'locked' | 'hidden' | 'musicAllowed' | 'blockedMusicBotIds'>
>;

interface GuildConfigRow {
  guild_id: string;
  join_to_create_channel_id: string;
  member_role_id: string | null;
  music_bot_role_id: string | null;
  music_bot_ids: string;
  name_prefix: string;
  updated_at: number;
}

interface TempRoomRow {
  channel_id: string;
  guild_id: string;
  owner_id: string;
  panel_message_id: string | null;
  locked: number;
  hidden: number;
  music_allowed: number;
  blocked_music_bot_ids: string;
  created_at: number;
}

interface UserPrefRow {
  guild_id: string;
  user_id: string;
  room_name: string | null;
  user_limit: number | null;
}

function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapConfig(row: GuildConfigRow): GuildConfig {
  return {
    guildId: row.guild_id,
    joinToCreateChannelId: row.join_to_create_channel_id,
    memberRoleId: row.member_role_id,
    musicBotRoleId: row.music_bot_role_id,
    musicBotIds: parseIdList(row.music_bot_ids),
    namePrefix: row.name_prefix,
    updatedAt: row.updated_at,
  };
}

function mapRoom(row: TempRoomRow): TempRoom {
  return {
    channelId: row.channel_id,
    guildId: row.guild_id,
    ownerId: row.owner_id,
    panelMessageId: row.panel_message_id,
    locked: row.locked === 1,
    hidden: row.hidden === 1,
    musicAllowed: row.music_allowed === 1,
    blockedMusicBotIds: parseIdList(row.blocked_music_bot_ids),
    createdAt: row.created_at,
  };
}

function mapUserPref(row: UserPrefRow): UserPref {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    roomName: row.room_name,
    userLimit: row.user_limit,
  };
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export interface Store {
  getConfig(guildId: string): GuildConfig | null;
  saveConfig(cfg: GuildConfig): void;
  getRoom(channelId: string): TempRoom | null;
  findRoomByOwner(guildId: string, ownerId: string): TempRoom | null;
  listRooms(guildId?: string): TempRoom[];
  createRoom(room: TempRoom): void;
  updateRoom(channelId: string, patch: TempRoomPatch): TempRoom | null;
  deleteRoom(channelId: string): void;
  getUserPref(guildId: string, userId: string): UserPref | null;
  saveUserPref(pref: UserPref): void;
  close(): void;
}

/**
 * Abre o banco SQLite nativo (node:sqlite) com persistência leve em modo WAL.
 */
export function openStore(dbPath: string): Store {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS guild_configs (
      guild_id TEXT PRIMARY KEY,
      join_to_create_channel_id TEXT NOT NULL,
      member_role_id TEXT,
      music_bot_role_id TEXT,
      music_bot_ids TEXT NOT NULL DEFAULT '[]',
      name_prefix TEXT NOT NULL DEFAULT '│',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS temp_rooms (
      channel_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      panel_message_id TEXT,
      locked INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      music_allowed INTEGER NOT NULL DEFAULT 1,
      blocked_music_bot_ids TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_temp_rooms_guild_owner
      ON temp_rooms (guild_id, owner_id);

    CREATE TABLE IF NOT EXISTS user_prefs (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      room_name TEXT,
      user_limit INTEGER,
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  ensureColumn(db, 'guild_configs', 'music_bot_ids', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'temp_rooms', 'blocked_music_bot_ids', "TEXT NOT NULL DEFAULT '[]'");

  const stmtGetConfig = db.prepare('SELECT * FROM guild_configs WHERE guild_id = ?');
  const stmtSaveConfig = db.prepare(`
    INSERT INTO guild_configs (
      guild_id, join_to_create_channel_id, member_role_id, music_bot_role_id, music_bot_ids, name_prefix, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      join_to_create_channel_id = excluded.join_to_create_channel_id,
      member_role_id = excluded.member_role_id,
      music_bot_role_id = excluded.music_bot_role_id,
      music_bot_ids = excluded.music_bot_ids,
      name_prefix = excluded.name_prefix,
      updated_at = excluded.updated_at
  `);

  const stmtGetRoom = db.prepare('SELECT * FROM temp_rooms WHERE channel_id = ?');
  const stmtFindByOwner = db.prepare('SELECT * FROM temp_rooms WHERE guild_id = ? AND owner_id = ? LIMIT 1');
  const stmtListAllRooms = db.prepare('SELECT * FROM temp_rooms ORDER BY created_at ASC');
  const stmtListGuildRooms = db.prepare('SELECT * FROM temp_rooms WHERE guild_id = ? ORDER BY created_at ASC');
  const stmtCreateRoom = db.prepare(`
    INSERT INTO temp_rooms (
      channel_id, guild_id, owner_id, panel_message_id, locked, hidden, music_allowed, blocked_music_bot_ids, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdateRoom = db.prepare(`
    UPDATE temp_rooms
    SET owner_id = ?, panel_message_id = ?, locked = ?, hidden = ?, music_allowed = ?, blocked_music_bot_ids = ?
    WHERE channel_id = ?
  `);
  const stmtDeleteRoom = db.prepare('DELETE FROM temp_rooms WHERE channel_id = ?');

  const stmtGetUserPref = db.prepare('SELECT * FROM user_prefs WHERE guild_id = ? AND user_id = ?');
  const stmtSaveUserPref = db.prepare(`
    INSERT INTO user_prefs (guild_id, user_id, room_name, user_limit)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET
      room_name = excluded.room_name,
      user_limit = excluded.user_limit
  `);

  return {
    getConfig(guildId) {
      const row = stmtGetConfig.get(guildId) as GuildConfigRow | undefined;
      return row ? mapConfig(row) : null;
    },

    saveConfig(cfg) {
      stmtSaveConfig.run(
        cfg.guildId,
        cfg.joinToCreateChannelId,
        cfg.memberRoleId,
        cfg.musicBotRoleId,
        JSON.stringify(cfg.musicBotIds),
        cfg.namePrefix,
        cfg.updatedAt,
      );
    },

    getRoom(channelId) {
      const row = stmtGetRoom.get(channelId) as TempRoomRow | undefined;
      return row ? mapRoom(row) : null;
    },

    findRoomByOwner(guildId, ownerId) {
      const row = stmtFindByOwner.get(guildId, ownerId) as TempRoomRow | undefined;
      return row ? mapRoom(row) : null;
    },

    listRooms(guildId) {
      const rows = (guildId ? stmtListGuildRooms.all(guildId) : stmtListAllRooms.all()) as unknown as TempRoomRow[];
      return rows.map(mapRoom);
    },

    createRoom(room) {
      stmtCreateRoom.run(
        room.channelId,
        room.guildId,
        room.ownerId,
        room.panelMessageId,
        room.locked ? 1 : 0,
        room.hidden ? 1 : 0,
        room.musicAllowed ? 1 : 0,
        JSON.stringify(room.blockedMusicBotIds),
        room.createdAt,
      );
    },

    updateRoom(channelId, patch) {
      const existing = this.getRoom(channelId);
      if (!existing) return null;
      const next: TempRoom = { ...existing, ...patch };
      stmtUpdateRoom.run(
        next.ownerId,
        next.panelMessageId,
        next.locked ? 1 : 0,
        next.hidden ? 1 : 0,
        next.musicAllowed ? 1 : 0,
        JSON.stringify(next.blockedMusicBotIds),
        channelId,
      );
      return next;
    },

    deleteRoom(channelId) {
      stmtDeleteRoom.run(channelId);
    },

    getUserPref(guildId, userId) {
      const row = stmtGetUserPref.get(guildId, userId) as UserPrefRow | undefined;
      return row ? mapUserPref(row) : null;
    },

    saveUserPref(pref) {
      stmtSaveUserPref.run(pref.guildId, pref.userId, pref.roomName, pref.userLimit);
    },

    close() {
      db.close();
    },
  };
}
