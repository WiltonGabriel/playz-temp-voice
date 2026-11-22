import {
  ActionRowBuilder,
  ChannelType,
  Client,
  GatewayIntentBits,
  Guild,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Interaction,
} from 'discord.js';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSetupPanel, checkMissingPermissions } from './panel.js';
import { createRoomController } from './rooms.js';
import { openStore, type GuildConfig, type Store } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });

interface SeedConfigJson {
  guildId?: string;
  tempVoice?: {
    guildId?: string;
    joinToCreateChannelId?: string;
    memberRoleId?: string | null;
    musicBotRoleId?: string | null;
    musicBotIds?: string[];
    namePrefix?: string;
  };
}

function seedFromConfigFile(store: Store) {
  const configPath = path.join(projectRoot, 'config.json');
  if (!fs.existsSync(configPath)) return;

  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as SeedConfigJson;
    const guildId = raw.guildId ?? raw.tempVoice?.guildId;
    const joinId = raw.tempVoice?.joinToCreateChannelId;
    if (!guildId || !joinId) return;

    if (!store.getConfig(guildId)) {
      store.saveConfig({
        guildId,
        joinToCreateChannelId: joinId,
        memberRoleId: raw.tempVoice?.memberRoleId ?? null,
        musicBotRoleId: raw.tempVoice?.musicBotRoleId ?? null,
        musicBotIds: Array.isArray(raw.tempVoice?.musicBotIds) ? raw.tempVoice.musicBotIds : [],
        namePrefix: raw.tempVoice?.namePrefix ?? '│',
        updatedAt: Date.now(),
      });
      console.log(`Configuração inicial importada de config.json para guild ${guildId}.`);
    }
  } catch (err) {
    console.warn('Falha ao ler config.json opcional:', err);
  }
}

function getDiagnostics(guild: Guild, cfg: GuildConfig | null) {
  const me = guild.members.me;
  const granted = me ? me.permissions.toArray() : [];
  const missingPerms = checkMissingPermissions(granted);

  let musicRoleHierarchyWarning = false;
  if (me && cfg?.musicBotRoleId) {
    const musicRole = guild.roles.cache.get(cfg.musicBotRoleId);
    if (musicRole && me.roles.highest.position <= musicRole.position) {
      musicRoleHierarchyWarning = true;
    }
  }

  return { missingPerms, musicRoleHierarchyWarning };
}

function renderSetupPayload(guild: Guild, store: Store) {
  const config = store.getConfig(guild.id);
  const { missingPerms, musicRoleHierarchyWarning } = getDiagnostics(guild, config);
  return buildSetupPanel({ config, missingPerms, musicRoleHierarchyWarning });
}

function mergeConfig(store: Store, guildId: string, patch: Partial<GuildConfig>): GuildConfig {
  const existing = store.getConfig(guildId);
  const next: GuildConfig = {
    guildId,
    joinToCreateChannelId: patch.joinToCreateChannelId ?? existing?.joinToCreateChannelId ?? '',
    memberRoleId: patch.memberRoleId !== undefined ? patch.memberRoleId : existing?.memberRoleId ?? null,
    musicBotRoleId:
      patch.musicBotRoleId !== undefined ? patch.musicBotRoleId : existing?.musicBotRoleId ?? null,
    musicBotIds: patch.musicBotIds ?? existing?.musicBotIds ?? [],
    namePrefix: patch.namePrefix ?? existing?.namePrefix ?? '│',
    updatedAt: Date.now(),
  };
  store.saveConfig(next);
  return next;
}

function buildCommands() {
  return [
    new SlashCommandBuilder()
      .setName('setup')
      .setDescription('Abre o assistente interativo ou salva a configuração das salas temporárias.')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addChannelOption((opt) =>
        opt
          .setName('criar_sala')
          .setDescription('Canal de voz gatilho (opcional — você pode escolher ou criar no painel)')
          .addChannelTypes(ChannelType.GuildVoice)
          .setRequired(false),
      )
      .addRoleOption((opt) =>
        opt
          .setName('cargo_membro')
          .setDescription('Cargo base dos membros (caso @everyone não veja os canais)')
          .setRequired(false),
      )
      .addRoleOption((opt) =>
        opt
          .setName('cargo_musica')
          .setDescription('Cargo dos bots de música para controle por sala e auto-deafen')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('prefixo')
          .setDescription('Prefixo no nome das salas criadas (padrão: │)')
          .setMaxLength(10)
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('fixar_painel')
          .setDescription('Mantém o painel visível no canal (ideal para canais privados da Staff)')
          .setRequired(false),
      ),

    new SlashCommandBuilder()
      .setName('status')
      .setDescription('Mostra a configuração atual, permissões e salas temporárias ativas.')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  ].map((c) => c.toJSON());
}

async function handleSlashCommand(interaction: ChatInputCommandInteraction, store: Store) {
  if (!interaction.inCachedGuild()) return;

  if (interaction.commandName === 'setup') {
    const triggerChannel = interaction.options.getChannel('criar_sala');
    const memberRole = interaction.options.getRole('cargo_membro');
    const musicRole = interaction.options.getRole('cargo_musica');
    const prefix = interaction.options.getString('prefixo')?.trim();
    const pinInChannel = interaction.options.getBoolean('fixar_painel') ?? false;

    if (triggerChannel || memberRole || musicRole || prefix) {
      mergeConfig(store, interaction.guildId, {
        ...(triggerChannel ? { joinToCreateChannelId: triggerChannel.id } : {}),
        ...(memberRole ? { memberRoleId: memberRole.id } : {}),
        ...(musicRole ? { musicBotRoleId: musicRole.id } : {}),
        ...(prefix ? { namePrefix: prefix } : {}),
      });
    }

    const payload = renderSetupPayload(interaction.guild, store);
    if (pinInChannel) {
      await interaction.reply({ ...payload });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (interaction.commandName === 'status') {
    const cfg = store.getConfig(interaction.guildId);
    const rooms = store.listRooms(interaction.guildId);
    const { missingPerms, musicRoleHierarchyWarning } = getDiagnostics(interaction.guild, cfg);

    if (!cfg || !cfg.joinToCreateChannelId) {
      await interaction.reply({
        content: 'Servidor ainda não configurado. Execute `/setup` para escolher ou criar o canal gatilho.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const diag =
      missingPerms.length === 0 && !musicRoleHierarchyWarning
        ? '✅ Permissões e hierarquia OK'
        : [
            ...(missingPerms.length > 0 ? [`⚠️ Faltam permissões: **${missingPerms.join(', ')}**`] : []),
            ...(musicRoleHierarchyWarning
              ? ['⚠️ Cargo do bot precisa ficar **acima** de Bots de Música.']
              : []),
          ].join('\n');

    const musicBotsList =
      cfg.musicBotIds.length > 0 ? cfg.musicBotIds.map((id) => `<@${id}>`).join(', ') : '`nenhum`';

    await interaction.reply({
      content: [
        `**Configuração atual**`,
        `• Gatilho: <#${cfg.joinToCreateChannelId}>`,
        `• Bots de música (seleção por sala): ${musicBotsList}`,
        `• Cargo base: ${cfg.memberRoleId ? `<@&${cfg.memberRoleId}>` : '`@everyone`'}`,
        `• Cargo de música: ${cfg.musicBotRoleId ? `<@&${cfg.musicBotRoleId}>` : '`nenhum`'}`,
        `• Prefixo: \`${cfg.namePrefix}\``,
        `• Salas ativas agora: **${rooms.length}**`,
        ``,
        diag,
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleSetupInteraction(interaction: Interaction, store: Store): Promise<boolean> {
  const customId = 'customId' in interaction ? interaction.customId : '';
  if (!customId.startsWith('setup:') && !customId.startsWith('setup_modal:')) {
    return false;
  }

  if (!interaction.inCachedGuild()) return true;

  if (!interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
    if (interaction.isRepliable()) {
      await interaction.reply({
        content: 'Apenas Administradores podem alterar o setup.',
        flags: MessageFlags.Ephemeral,
      });
    }
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'setup:trigger') {
    mergeConfig(store, interaction.guildId, { joinToCreateChannelId: interaction.values[0] });
    await interaction.update({ content: null, ...renderSetupPayload(interaction.guild, store) });
    return true;
  }

  if (interaction.isUserSelectMenu() && customId === 'setup:music_bots') {
    const botIds: string[] = [];
    let ignoredHumans = 0;

    for (const id of interaction.values) {
      const member = await interaction.guild.members.fetch(id).catch(() => null);
      if (member?.user.bot) {
        botIds.push(member.id);
      } else {
        ignoredHumans++;
      }
    }

    mergeConfig(store, interaction.guildId, { musicBotIds: botIds });
    await interaction.update({
      content:
        ignoredHumans > 0
          ? `⚠️ ${ignoredHumans} conta(s) humana(s) ignorada(s) — selecione apenas contas de bot.`
          : null,
      ...renderSetupPayload(interaction.guild, store),
    });
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId === 'setup:member_role') {
    mergeConfig(store, interaction.guildId, { memberRoleId: interaction.values[0] ?? null });
    await interaction.update({ content: null, ...renderSetupPayload(interaction.guild, store) });
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId === 'setup:music_role') {
    mergeConfig(store, interaction.guildId, { musicBotRoleId: interaction.values[0] ?? null });
    await interaction.update({ content: null, ...renderSetupPayload(interaction.guild, store) });
    return true;
  }

  if (interaction.isButton() && customId === 'setup:clear_roles') {
    mergeConfig(store, interaction.guildId, {
      memberRoleId: null,
      musicBotRoleId: null,
      musicBotIds: [],
    });
    await interaction.update({ content: null, ...renderSetupPayload(interaction.guild, store) });
    return true;
  }

  if (interaction.isButton() && customId === 'setup:prefix') {
    const existing = store.getConfig(interaction.guildId);
    const modal = new ModalBuilder()
      .setCustomId('setup_modal:prefix')
      .setTitle('Prefixo das salas')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('prefix')
            .setLabel('Prefixo antes do nome da sala')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(10)
            .setValue(existing?.namePrefix ?? '│')
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'setup_modal:prefix') {
    const prefix = interaction.fields.getTextInputValue('prefix').trim() || '│';
    mergeConfig(store, interaction.guildId, { namePrefix: prefix });
    const payload = renderSetupPayload(interaction.guild, store);
    if (interaction.isFromMessage()) {
      await interaction.update({ content: null, ...payload });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (interaction.isButton() && customId === 'setup:autocreate') {
    await interaction.deferUpdate();

    const existing = store.getConfig(interaction.guildId);
    let trigger = interaction.guild.channels.cache.find(
      (c) =>
        c.type === ChannelType.GuildVoice &&
        (c.name.toLowerCase().includes('criar sala') || c.name.toLowerCase().includes('criar call')),
    );

    if (!trigger) {
      const category = await interaction.guild.channels.create({
        name: 'sᴀʟᴀs',
        type: ChannelType.GuildCategory,
        reason: 'Setup automático Playz Temp Voice',
      });

      if (existing?.memberRoleId && existing.memberRoleId !== interaction.guild.id) {
        await category.permissionOverwrites.edit(interaction.guild.id, {
          ViewChannel: false,
          Connect: false,
        });
        await category.permissionOverwrites.edit(existing.memberRoleId, {
          ViewChannel: true,
          Connect: true,
          Speak: true,
        });
      }

      if (existing?.musicBotRoleId) {
        await category.permissionOverwrites.edit(existing.musicBotRoleId, {
          ViewChannel: true,
          Connect: true,
          Speak: true,
        });
      }

      for (const botId of existing?.musicBotIds ?? []) {
        await category.permissionOverwrites
          .edit(botId, { ViewChannel: true, Connect: true, Speak: true })
          .catch(() => {});
      }

      trigger = await interaction.guild.channels.create({
        name: '│ Criar sala',
        type: ChannelType.GuildVoice,
        parent: category.id,
        reason: 'Setup automático Playz Temp Voice',
      });
    }

    mergeConfig(store, interaction.guildId, { joinToCreateChannelId: trigger.id });
    await interaction.editReply({ content: null, ...renderSetupPayload(interaction.guild, store) });
    return true;
  }

  return false;
}

async function main() {
  const token = process.env.BOT_TOKEN || process.env.DISCORD_TOKEN;
  if (!token) {
    throw new Error('BOT_TOKEN não encontrado no .env ou nas variáveis de ambiente.');
  }

  const dataDir = process.env.DATA_DIR || path.join(projectRoot, 'data');
  const store = openStore(path.join(dataDir, 'temp-voice.db'));
  seedFromConfigFile(store);

  const rooms = createRoomController(store);
  const commands = buildCommands();

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  client.once('clientReady', async () => {
    console.log(`Conectado como ${client.user?.tag}`);
    for (const guild of client.guilds.cache.values()) {
      await guild.commands.set(commands).catch((err) => {
        console.warn(`Falha ao registrar comandos em ${guild.name}:`, err);
      });
    }
    await rooms.reconcile(client);
  });

  client.on('guildCreate', async (guild) => {
    await guild.commands.set(commands).catch(() => {});
  });

  client.on('channelDelete', (channel) => {
    rooms.onChannelDelete(channel.id);
  });

  client.on('voiceStateUpdate', async (oldState, newState) => {
    try {
      await rooms.onVoiceStateUpdate(oldState, newState);
    } catch (err) {
      console.error('Erro em voiceStateUpdate:', err);
    }
  });

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction, store);
        return;
      }
      if (await handleSetupInteraction(interaction, store)) return;
      await rooms.onInteraction(interaction);
    } catch (err) {
      console.error('Erro em interactionCreate:', err);
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction
          .reply({ content: 'Erro ao processar ação.', flags: MessageFlags.Ephemeral })
          .catch(() => {});
      }
    }
  });

  const shutdown = async () => {
    await client.destroy();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await client.login(token);
}

main().catch((err) => {
  console.error('Erro fatal:', err);
  process.exit(1);
});
