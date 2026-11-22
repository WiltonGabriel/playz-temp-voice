import { describe, expect, it } from 'vitest';
import {
  buildControlPanel,
  buildMusicSelectorPanel,
  buildSetupPanel,
  canKickTarget,
  checkMissingPermissions,
  computeMusicBotDiff,
  formatRoomName,
  parseUserLimit,
  RenameRateLimiter,
  REQUIRED_BOT_PERMISSIONS,
  resolveToggleTargetId,
} from '../src/panel.js';
import { openStore } from '../src/store.js';

describe('panel policies', () => {
  it('normalizes room names without duplicating prefix', () => {
    expect(formatRoomName('  Squad   Ranked \n', '│')).toBe('│ Squad Ranked');
    expect(formatRoomName('│ Duo Chill', '│')).toBe('│ Duo Chill');
    expect(formatRoomName('   ', '│')).toBe('│ Sala');
    expect(formatRoomName('a'.repeat(80), '│').length).toBeLessThanOrEqual(50);
  });

  it('validates user limit between 0 and 99', () => {
    expect(parseUserLimit('0')).toBe(0);
    expect(parseUserLimit('12')).toBe(12);
    expect(parseUserLimit('99')).toBe(99);
    expect(parseUserLimit('100')).toBeNull();
    expect(parseUserLimit('-1')).toBeNull();
    expect(parseUserLimit('abc')).toBeNull();
  });

  it('resolves toggle target for open vs closed servers', () => {
    expect(resolveToggleTargetId('guild-1', null)).toBe('guild-1');
    expect(resolveToggleTargetId('guild-1', 'guild-1')).toBe('guild-1');
    expect(resolveToggleTargetId('guild-1', 'role-player')).toBe('role-player');
  });

  it('enforces Discord 2-per-10min rename rate limit per channel', () => {
    const limiter = new RenameRateLimiter(2, 600_000);
    expect(limiter.tryConsume('ch-1', 1_000)).toEqual({ allowed: true });
    expect(limiter.tryConsume('ch-1', 2_000)).toEqual({ allowed: true });

    const blocked = limiter.tryConsume('ch-1', 3_000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }

    expect(limiter.tryConsume('ch-2', 3_000)).toEqual({ allowed: true });
    expect(limiter.tryConsume('ch-1', 601_500)).toEqual({ allowed: true });
  });

  it('blocks self-kick, admin-kick, and bot-kick via kick menu', () => {
    expect(
      canKickTarget({ actorId: 'u1', targetId: 'u1', targetIsAdmin: false, targetIsBot: false }),
    ).toEqual({ allowed: false, reason: 'Você não pode expulsar a si mesmo.' });

    expect(
      canKickTarget({ actorId: 'u1', targetId: 'u2', targetIsAdmin: true, targetIsBot: false }),
    ).toEqual({ allowed: false, reason: 'Não é possível expulsar um Administrador.' });

    expect(
      canKickTarget({ actorId: 'u1', targetId: 'b1', targetIsAdmin: false, targetIsBot: true }),
    ).toEqual({ allowed: false, reason: 'Para remover bots de música, use o botão Música.' });

    expect(
      canKickTarget({ actorId: 'u1', targetId: 'u3', targetIsAdmin: false, targetIsBot: false }),
    ).toEqual({ allowed: true });
  });

  it('computes music bot diff for all, partial, and none allowed', () => {
    const configured = ['bot-1', 'bot-2', 'bot-3'];
    expect(computeMusicBotDiff(configured, ['bot-1', 'bot-2', 'bot-3'])).toEqual({
      allowedIds: ['bot-1', 'bot-2', 'bot-3'],
      blockedIds: [],
    });
    expect(computeMusicBotDiff(configured, ['bot-2'])).toEqual({
      allowedIds: ['bot-2'],
      blockedIds: ['bot-1', 'bot-3'],
    });
    expect(computeMusicBotDiff(configured, [])).toEqual({
      allowedIds: [],
      blockedIds: ['bot-1', 'bot-2', 'bot-3'],
    });
  });

  it('renders control panel with granular music status and music selector panel', () => {
    const baseRoom = {
      channelId: 'ch-1',
      guildId: 'g-1',
      ownerId: 'u-1',
      panelMessageId: null,
      locked: true,
      hidden: false,
      musicAllowed: true,
      blockedMusicBotIds: ['bot-1'],
      createdAt: 1000,
    };

    const partialMusic = buildControlPanel(baseRoom, 5, 2, false);
    const desc = partialMusic.embeds[0].toJSON().description ?? '';
    expect(desc).toContain('Trancada');
    expect(desc).toContain('Visível');
    expect(desc).toContain('5');
    expect(desc).toContain('1/2 liberados');
    expect(partialMusic.components[1].components).toHaveLength(4);

    const withoutMusic = buildControlPanel({ ...baseRoom, blockedMusicBotIds: [] }, 0, 0, false);
    expect(withoutMusic.components[1].components).toHaveLength(3);

    const selector = buildMusicSelectorPanel({
      roomId: 'ch-1',
      bots: [
        { id: 'bot-1', name: 'Music Bot 1' },
        { id: 'bot-2', name: 'Music Bot 2' },
      ],
      blockedIds: ['bot-1'],
    });
    expect(selector.components).toHaveLength(2);
    const menuOptions = selector.components[0].toJSON().components[0];
    if (menuOptions.type === 3) {
      expect(menuOptions.options[0].default).toBe(false);
      expect(menuOptions.options[1].default).toBe(true);
    }
    expect(selector.components[1].components).toHaveLength(2);
  });

  it('checks missing bot permissions and renders interactive setup panel within 5 rows', () => {
    const allKeys = REQUIRED_BOT_PERMISSIONS.map((p) => p.key);
    expect(checkMissingPermissions(allKeys)).toEqual([]);
    expect(checkMissingPermissions(['Administrator'])).toEqual([]);

    const missing = checkMissingPermissions(allKeys.filter((k) => k !== 'ManageRoles' && k !== 'Speak'));
    expect(missing).toEqual(['Gerenciar cargos', 'Falar']);

    const panelOk = buildSetupPanel({
      config: {
        guildId: 'g-1',
        joinToCreateChannelId: 'vc-1',
        memberRoleId: 'r-player',
        musicBotRoleId: null,
        musicBotIds: ['bot-1', 'bot-2'],
        namePrefix: '│',
        updatedAt: 100,
      },
      missingPerms: [],
      musicRoleHierarchyWarning: false,
    });
    expect(panelOk.components).toHaveLength(5);
    const okDesc = panelOk.embeds[0].toJSON().description ?? '';
    expect(okDesc).toContain('Permissões e hierarquia OK');
    expect(okDesc).toContain('<@bot-1>, <@bot-2>');

    const panelWarn = buildSetupPanel({
      config: null,
      missingPerms: missing,
      musicRoleHierarchyWarning: true,
    });
    const warnDesc = panelWarn.embeds[0].toJSON().description ?? '';
    expect(warnDesc).toContain('Gerenciar cargos, Falar');
    expect(warnDesc).toContain('acima');
  });
});

describe('sqlite store', () => {
  it('persists guild configs, musicBotIds, temp rooms, blockedMusicBotIds, and user preferences in memory', () => {
    const store = openStore(':memory:');
    try {
      store.saveConfig({
        guildId: 'g-1',
        joinToCreateChannelId: 'vc-trigger',
        memberRoleId: 'role-player',
        musicBotRoleId: 'role-music',
        musicBotIds: ['bot-1', 'bot-2'],
        namePrefix: '│',
        updatedAt: 100,
      });

      const cfg = store.getConfig('g-1');
      expect(cfg?.joinToCreateChannelId).toBe('vc-trigger');
      expect(cfg?.memberRoleId).toBe('role-player');
      expect(cfg?.musicBotIds).toEqual(['bot-1', 'bot-2']);

      store.saveUserPref({
        guildId: 'g-1',
        userId: 'user-1',
        roomName: '│ Ranked Duo',
        userLimit: 2,
      });
      expect(store.getUserPref('g-1', 'user-1')).toEqual({
        guildId: 'g-1',
        userId: 'user-1',
        roomName: '│ Ranked Duo',
        userLimit: 2,
      });

      store.createRoom({
        channelId: 'vc-1',
        guildId: 'g-1',
        ownerId: 'user-1',
        panelMessageId: 'msg-1',
        locked: false,
        hidden: false,
        musicAllowed: true,
        blockedMusicBotIds: [],
        createdAt: 200,
      });

      expect(store.findRoomByOwner('g-1', 'user-1')?.channelId).toBe('vc-1');

      const updated = store.updateRoom('vc-1', {
        locked: true,
        ownerId: 'user-2',
        blockedMusicBotIds: ['bot-1'],
      });
      expect(updated?.locked).toBe(true);
      expect(updated?.ownerId).toBe('user-2');
      expect(updated?.blockedMusicBotIds).toEqual(['bot-1']);
      expect(store.findRoomByOwner('g-1', 'user-1')).toBeNull();
      expect(store.findRoomByOwner('g-1', 'user-2')?.channelId).toBe('vc-1');

      store.deleteRoom('vc-1');
      expect(store.listRooms('g-1')).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});
