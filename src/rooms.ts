import {
  ActionRowBuilder,
  ChannelType,
  Client,
  Guild,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  VoiceChannel,
  type Interaction,
  type VoiceState,
} from 'discord.js';
import {
  buildControlPanel,
  buildMusicSelectorPanel,
  canKickTarget,
  computeMusicBotDiff,
  formatRoomName,
  parseUserLimit,
  RenameRateLimiter,
  resolveToggleTargetId,
} from './panel.js';
import type { GuildConfig, Store, TempRoom } from './store.js';

const CREATE_COOLDOWN_MS = 5_000;

function getHumanVoiceIds(channel: VoiceChannel): string[] {
  const ids: string[] = [];
  for (const vs of channel.guild.voiceStates.cache.values()) {
    if (vs.channelId === channel.id && !vs.member?.user.bot) {
      ids.push(vs.id);
    }
  }
  return ids;
}

function isConfiguredMusicBot(cfg: GuildConfig | null, memberId: string, roleIds: Set<string>): boolean {
  if (!cfg) return false;
  if (cfg.musicBotIds.includes(memberId)) return true;
  return Boolean(cfg.musicBotRoleId && roleIds.has(cfg.musicBotRoleId));
}

async function resolveConfiguredMusicBots(
  guild: Guild,
  musicBotIds: ReadonlyArray<string>,
): Promise<Array<{ id: string; name: string }>> {
  const results: Array<{ id: string; name: string }> = [];
  for (const id of musicBotIds) {
    const member = await guild.members.fetch(id).catch(() => null);
    results.push({ id, name: member?.displayName ?? member?.user.username ?? `Bot ${id}` });
  }
  return results;
}

async function applyMusicBotPermissions(
  channel: VoiceChannel,
  allowedIds: ReadonlyArray<string>,
  blockedIds: ReadonlyArray<string>,
): Promise<void> {
  for (const botId of allowedIds) {
    await channel.permissionOverwrites
      .edit(botId, { ViewChannel: true, Connect: true, Speak: true })
      .catch(() => {});
  }

  const blockedSet = new Set(blockedIds);
  for (const botId of blockedSet) {
    await channel.permissionOverwrites.edit(botId, { Connect: false }).catch(() => {});
  }

  for (const member of channel.members.values()) {
    if (member.user.bot && blockedSet.has(member.id)) {
      await member.voice.disconnect('Bloqueado pelo responsável da sala').catch(() => {});
    }
  }
}

export function createRoomController(store: Store) {
  const createCooldowns = new Map<string, number>();
  const renameLimiter = new RenameRateLimiter();

  function isOnCooldown(userId: string): boolean {
    const now = Date.now();
    const prev = createCooldowns.get(userId);
    if (prev !== undefined && now - prev < CREATE_COOLDOWN_MS) {
      return true;
    }
    createCooldowns.set(userId, now);
    if (createCooldowns.size > 500) {
      for (const [k, ts] of createCooldowns) {
        if (now - ts >= CREATE_COOLDOWN_MS) createCooldowns.delete(k);
      }
    }
    return false;
  }

  async function refreshPanel(channel: VoiceChannel, room: TempRoom, cfg: GuildConfig | null) {
    if (!room.panelMessageId) return;
    const msg = await channel.messages.fetch(room.panelMessageId).catch(() => null);
    if (!msg) return;
    const panel = buildControlPanel(
      room,
      channel.userLimit,
      cfg?.musicBotIds.length ?? 0,
      Boolean(cfg?.musicBotRoleId),
    );
    await msg.edit(panel).catch(() => {});
  }

  async function transferOwnership(
    channel: VoiceChannel,
    room: TempRoom,
    newOwnerId: string,
    cfg: GuildConfig | null,
  ): Promise<TempRoom | null> {
    await channel.permissionOverwrites
      .edit(newOwnerId, { ViewChannel: true, Connect: true, Speak: true })
      .catch(() => {});
    const updated = store.updateRoom(channel.id, { ownerId: newOwnerId });
    if (updated) {
      await refreshPanel(channel, updated, cfg);
    }
    return updated;
  }

  async function cleanupEmptyRoom(channel: VoiceChannel) {
    store.deleteRoom(channel.id);
    renameLimiter.clear(channel.id);
    for (const member of channel.members.values()) {
      if (member.user.bot) {
        await member.voice.disconnect('Sala temporária encerrada').catch(() => {});
      }
    }
    await channel.delete('TempVoice: sala vazia').catch(() => {});
  }

  return {
    async reconcile(client: Client) {
      for (const room of store.listRooms()) {
        const guild = client.guilds.cache.get(room.guildId);
        if (!guild) {
          store.deleteRoom(room.channelId);
          continue;
        }

        const fetched = await guild.channels.fetch(room.channelId).catch(() => null);
        if (!fetched || fetched.type !== ChannelType.GuildVoice) {
          store.deleteRoom(room.channelId);
          renameLimiter.clear(room.channelId);
          continue;
        }

        const humanIds = getHumanVoiceIds(fetched);
        if (humanIds.length === 0) {
          await cleanupEmptyRoom(fetched);
          continue;
        }

        const cfg = store.getConfig(guild.id);
        if (!humanIds.includes(room.ownerId)) {
          await transferOwnership(fetched, room, humanIds[0], cfg);
        }
      }
    },

    onChannelDelete(channelId: string) {
      store.deleteRoom(channelId);
      renameLimiter.clear(channelId);
    },

    async onVoiceStateUpdate(oldState: VoiceState, newState: VoiceState) {
      const guild = newState.guild || oldState.guild;
      const cfg = store.getConfig(guild.id);

      // 1. Auto-deafen para bots de música em qualquer canal de voz
      if (newState.channelId && newState.member?.user.bot && !newState.serverDeaf) {
        const roleSet = new Set(newState.member.roles.cache.keys());
        if (isConfiguredMusicBot(cfg, newState.member.id, roleSet)) {
          await newState.member.voice
            .setDeaf(true, 'Auto-deafen para bots de música')
            .catch(() => {});
        }
      }

      // 2. Join-to-Create quando humano entra no canal gatilho
      if (
        cfg &&
        cfg.joinToCreateChannelId &&
        newState.channelId === cfg.joinToCreateChannelId &&
        newState.member &&
        !newState.member.user.bot
      ) {
        const existing = store.findRoomByOwner(guild.id, newState.member.id);
        if (existing) {
          const existingChannel = await guild.channels.fetch(existing.channelId).catch(() => null);
          if (existingChannel && existingChannel.type === ChannelType.GuildVoice) {
            await newState.member.voice.setChannel(existingChannel).catch(() => {});
            return;
          }
          store.deleteRoom(existing.channelId);
          renameLimiter.clear(existing.channelId);
        }

        if (isOnCooldown(newState.member.id)) return;

        const trigger = newState.channel;
        if (!trigger) return;

        const pref = store.getUserPref(guild.id, newState.member.id);
        const roomName = pref?.roomName
          ? formatRoomName(pref.roomName, cfg.namePrefix)
          : formatRoomName(`Sala de ${newState.member.displayName}`, cfg.namePrefix);

        const roomChannel = await guild.channels.create({
          name: roomName,
          type: ChannelType.GuildVoice,
          parent: trigger.parentId ?? undefined,
          userLimit: pref?.userLimit ?? 0,
          reason: 'TempVoice: sala criada',
        });

        await roomChannel.permissionOverwrites.edit(newState.member.id, {
          ViewChannel: true,
          Connect: true,
          Speak: true,
        });

        if (cfg.musicBotRoleId) {
          await roomChannel.permissionOverwrites.edit(cfg.musicBotRoleId, {
            ViewChannel: true,
            Connect: true,
            Speak: true,
          });
        }

        for (const botId of cfg.musicBotIds) {
          await roomChannel.permissionOverwrites
            .edit(botId, { ViewChannel: true, Connect: true, Speak: true })
            .catch(() => {});
        }

        await newState.member.voice.setChannel(roomChannel).catch(() => {});

        const tempRoom: TempRoom = {
          channelId: roomChannel.id,
          guildId: guild.id,
          ownerId: newState.member.id,
          panelMessageId: null,
          locked: false,
          hidden: false,
          musicAllowed: true,
          blockedMusicBotIds: [],
          createdAt: Date.now(),
        };

        const panelMsg = await roomChannel
          .send(
            buildControlPanel(
              tempRoom,
              roomChannel.userLimit,
              cfg.musicBotIds.length,
              Boolean(cfg.musicBotRoleId),
            ),
          )
          .catch(() => null);

        tempRoom.panelMessageId = panelMsg?.id ?? null;
        store.createRoom(tempRoom);
      }

      // 3. Saída de sala temporária (limpeza ou auto-transferência de posse)
      if (oldState.channelId && oldState.channelId !== newState.channelId) {
        const tracked = store.getRoom(oldState.channelId);
        if (!tracked) return;

        const channel = oldState.channel;
        if (!channel || channel.type !== ChannelType.GuildVoice) {
          store.deleteRoom(oldState.channelId);
          renameLimiter.clear(oldState.channelId);
          return;
        }

        const humanIds = getHumanVoiceIds(channel);
        if (humanIds.length === 0) {
          await cleanupEmptyRoom(channel);
          return;
        }

        if (oldState.member?.id === tracked.ownerId) {
          await transferOwnership(channel, tracked, humanIds[0], cfg);
        }
      }
    },

    async onInteraction(interaction: Interaction): Promise<boolean> {
      if (
        interaction.isButton() &&
        (interaction.customId.startsWith('tv:') || interaction.customId.startsWith('tv_music_all:'))
      ) {
        await handleButton(interaction);
        return true;
      }
      if (interaction.isModalSubmit() && interaction.customId.startsWith('tv_modal:')) {
        await handleModal(interaction);
        return true;
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('tv_music_sel:')) {
        await handleMusicSelectMenu(interaction);
        return true;
      }
      if (interaction.isUserSelectMenu() && interaction.customId.startsWith('tv_sel:')) {
        await handleUserSelectMenu(interaction);
        return true;
      }
      return false;
    },
  };

  async function resolveOwnedRoom(
    interaction: Extract<Interaction, { inCachedGuild(): boolean }>,
    roomId: string,
  ) {
    if (!interaction.inCachedGuild()) return null;

    const room = store.getRoom(roomId);
    const channel = interaction.guild.channels.cache.get(roomId);
    if (!room || !channel || channel.type !== ChannelType.GuildVoice) {
      if (interaction.isRepliable()) {
        await interaction.reply({
          content: 'Sala temporária não encontrada.',
          flags: MessageFlags.Ephemeral,
        });
      }
      return null;
    }

    const isAdmin = interaction.memberPermissions.has(PermissionFlagsBits.Administrator);
    if (!isAdmin && room.ownerId !== interaction.user.id) {
      if (interaction.isRepliable()) {
        await interaction.reply({
          content: 'Apenas o responsável da sala pode usar este controle.',
          flags: MessageFlags.Ephemeral,
        });
      }
      return null;
    }

    const cfg = store.getConfig(interaction.guildId);
    return {
      channel,
      room,
      cfg,
      memberRoleId: cfg?.memberRoleId ?? null,
      musicBotRoleId: cfg?.musicBotRoleId ?? null,
      musicBotIds: cfg?.musicBotIds ?? [],
      namePrefix: cfg?.namePrefix ?? '│',
    };
  }

  async function handleButton(interaction: Interaction) {
    if (!interaction.isButton()) return;

    if (interaction.customId.startsWith('tv_music_all:')) {
      const [, mode, roomId] = interaction.customId.split(':');
      const ctx = await resolveOwnedRoom(interaction, roomId);
      if (!ctx) return;

      const { channel, room, cfg, musicBotIds } = ctx;
      if (musicBotIds.length === 0) return;

      await interaction.deferUpdate();
      const allowAll = mode === 'allow';
      const allowedIds = allowAll ? musicBotIds : [];
      const blockedIds = allowAll ? [] : [...musicBotIds];

      await applyMusicBotPermissions(channel, allowedIds, blockedIds);

      const updated = store.updateRoom(room.channelId, {
        blockedMusicBotIds: blockedIds,
        musicAllowed: allowAll,
      });

      if (updated) {
        await refreshPanel(channel, updated, cfg);
      }

      const bots = await resolveConfiguredMusicBots(channel.guild, musicBotIds);
      await interaction.editReply(buildMusicSelectorPanel({ roomId, bots, blockedIds }));
      return;
    }

    const [, action, roomId] = interaction.customId.split(':');
    const ctx = await resolveOwnedRoom(interaction, roomId);
    if (!ctx) return;

    const { channel, room, cfg, memberRoleId, musicBotRoleId, musicBotIds } = ctx;

    if (action === 'rename') {
      const modal = new ModalBuilder()
        .setCustomId(`tv_modal:rename:${roomId}`)
        .setTitle('Renomear sala')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('name')
              .setLabel('Novo nome da sala')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(50)
              .setRequired(true),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    if (action === 'limit') {
      const modal = new ModalBuilder()
        .setCustomId(`tv_modal:limit:${roomId}`)
        .setTitle('Limite de participantes')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('limit')
              .setLabel('Vagas (0 = sem limite, máx 99)')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(2)
              .setRequired(true),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    if (action === 'lock') {
      await interaction.deferUpdate();
      const nextLocked = !room.locked;
      const targetId = resolveToggleTargetId(channel.guild.id, memberRoleId);
      const isClosedServer = targetId !== channel.guild.id;

      await channel.permissionOverwrites.edit(targetId, {
        Connect: nextLocked ? false : isClosedServer ? true : null,
      });

      const updated = store.updateRoom(room.channelId, { locked: nextLocked });
      if (updated) await refreshPanel(channel, updated, cfg);
      return;
    }

    if (action === 'hide') {
      await interaction.deferUpdate();
      const nextHidden = !room.hidden;
      const targetId = resolveToggleTargetId(channel.guild.id, memberRoleId);
      const isClosedServer = targetId !== channel.guild.id;

      await channel.permissionOverwrites.edit(targetId, {
        ViewChannel: nextHidden ? false : isClosedServer ? true : null,
      });

      const updated = store.updateRoom(room.channelId, { hidden: nextHidden });
      if (updated) await refreshPanel(channel, updated, cfg);
      return;
    }

    if (action === 'music') {
      if (musicBotIds.length > 0) {
        const bots = await resolveConfiguredMusicBots(channel.guild, musicBotIds);
        await interaction.reply({
          ...buildMusicSelectorPanel({ roomId, bots, blockedIds: room.blockedMusicBotIds }),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (musicBotRoleId) {
        await interaction.deferUpdate();
        const nextMusic = !room.musicAllowed;
        if (nextMusic) {
          await channel.permissionOverwrites.edit(musicBotRoleId, { Connect: true, Speak: true });
        } else {
          await channel.permissionOverwrites.edit(musicBotRoleId, { Connect: false });
          for (const member of channel.members.values()) {
            if (member.user.bot && member.roles.cache.has(musicBotRoleId)) {
              await member.voice.disconnect('Bloqueado pelo responsável da sala').catch(() => {});
            }
          }
        }
        const updated = store.updateRoom(room.channelId, { musicAllowed: nextMusic });
        if (updated) await refreshPanel(channel, updated, cfg);
      }
      return;
    }

    const placeholders: Record<string, string> = {
      allow: 'Selecione quem pode entrar/ver esta sala',
      kick: 'Selecione quem expulsar e bloquear da sala',
      transfer: 'Selecione o novo responsável (precisa estar na sala)',
    };

    if (action in placeholders) {
      const menu = new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId(`tv_sel:${action}:${roomId}`)
          .setPlaceholder(placeholders[action]),
      );
      await interaction.reply({ components: [menu], flags: MessageFlags.Ephemeral });
    }
  }

  async function handleMusicSelectMenu(interaction: Interaction) {
    if (!interaction.isStringSelectMenu()) return;
    const [, roomId] = interaction.customId.split(':');
    const ctx = await resolveOwnedRoom(interaction, roomId);
    if (!ctx) return;

    const { channel, room, cfg, musicBotIds } = ctx;
    if (musicBotIds.length === 0) return;

    await interaction.deferUpdate();
    const { allowedIds, blockedIds } = computeMusicBotDiff(musicBotIds, interaction.values);

    await applyMusicBotPermissions(channel, allowedIds, blockedIds);

    const updated = store.updateRoom(room.channelId, {
      blockedMusicBotIds: blockedIds,
      musicAllowed: allowedIds.length > 0,
    });

    if (updated) {
      await refreshPanel(channel, updated, cfg);
    }

    const bots = await resolveConfiguredMusicBots(channel.guild, musicBotIds);
    await interaction.editReply(buildMusicSelectorPanel({ roomId, bots, blockedIds }));
  }

  async function handleModal(interaction: Interaction) {
    if (!interaction.isModalSubmit()) return;
    const [, action, roomId] = interaction.customId.split(':');
    const ctx = await resolveOwnedRoom(interaction, roomId);
    if (!ctx) return;

    const { channel, room, cfg, namePrefix } = ctx;

    if (action === 'rename') {
      const rateCheck = renameLimiter.tryConsume(channel.id);
      if (!rateCheck.allowed) {
        await interaction.reply({
          content: `O Discord permite no máximo 2 renomeações a cada 10 minutos por canal. Tente novamente em ~${rateCheck.retryAfterSeconds}s.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferUpdate();
      const newName = formatRoomName(interaction.fields.getTextInputValue('name'), namePrefix);
      await channel.setName(newName);

      const prevPref = store.getUserPref(channel.guild.id, room.ownerId);
      store.saveUserPref({
        guildId: channel.guild.id,
        userId: room.ownerId,
        roomName: newName,
        userLimit: prevPref?.userLimit ?? null,
      });

      await refreshPanel(channel, room, cfg);
      return;
    }

    if (action === 'limit') {
      const limit = parseUserLimit(interaction.fields.getTextInputValue('limit'));
      if (limit === null) {
        await interaction.reply({
          content: 'Informe um número válido entre 0 e 99.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferUpdate();
      await channel.setUserLimit(limit);

      const prevPref = store.getUserPref(channel.guild.id, room.ownerId);
      store.saveUserPref({
        guildId: channel.guild.id,
        userId: room.ownerId,
        roomName: prevPref?.roomName ?? null,
        userLimit: limit,
      });

      await refreshPanel(channel, room, cfg);
    }
  }

  async function handleUserSelectMenu(interaction: Interaction) {
    if (!interaction.isUserSelectMenu()) return;
    const [, action, roomId] = interaction.customId.split(':');
    const ctx = await resolveOwnedRoom(interaction, roomId);
    if (!ctx) return;

    const { channel, room, cfg } = ctx;
    const targetId = interaction.values[0];
    const targetMember = await channel.guild.members.fetch(targetId).catch(() => null);

    if (!targetMember) {
      await interaction.reply({
        content: 'Usuário não encontrado no servidor.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'allow') {
      await channel.permissionOverwrites.edit(targetId, {
        ViewChannel: true,
        Connect: true,
        Speak: true,
      });
      await interaction.reply({
        content: `<@${targetId}> agora tem permissão para ver e entrar na sala.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'kick') {
      const check = canKickTarget({
        actorId: interaction.user.id,
        targetId,
        targetIsAdmin: targetMember.permissions.has(PermissionFlagsBits.Administrator),
        targetIsBot: targetMember.user.bot,
      });

      if (!check.allowed) {
        await interaction.reply({ content: check.reason!, flags: MessageFlags.Ephemeral });
        return;
      }

      await channel.permissionOverwrites.edit(targetId, { Connect: false });
      if (targetMember.voice.channelId === roomId) {
        await targetMember.voice.disconnect('Removido pelo responsável da sala').catch(() => {});
      }
      await interaction.reply({
        content: `<@${targetId}> foi removido(a) e bloqueado(a) desta sala.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'transfer') {
      if (targetMember.user.bot || targetMember.voice.channelId !== roomId) {
        await interaction.reply({
          content: 'O novo responsável precisa ser um membro humano presente dentro da sala.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await transferOwnership(channel, room, targetId, cfg);
      await interaction.reply({
        content: `Posse da sala transferida para <@${targetId}>.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
