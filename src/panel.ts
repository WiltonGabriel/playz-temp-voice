import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
} from 'discord.js';
import type { GuildConfig, TempRoom } from './store.js';

const MAX_ROOM_NAME_LENGTH = 50;

/**
 * Normaliza o nome da sala e aplica o prefixo sem duplicá-lo.
 */
export function formatRoomName(rawName: string, prefix = '│'): string {
  const cleanPrefix = prefix.trim();
  let sanitized = rawName.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

  if (cleanPrefix && sanitized.startsWith(cleanPrefix)) {
    sanitized = sanitized.slice(cleanPrefix.length).trim();
  }

  if (!sanitized) {
    sanitized = 'Sala';
  }

  const base = cleanPrefix ? `${cleanPrefix} ${sanitized}` : sanitized;
  return base.slice(0, MAX_ROOM_NAME_LENGTH).trim();
}

/**
 * Valida o limite de participantes (0 a 99). Retorna null se inválido.
 */
export function parseUserLimit(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (Number.isNaN(parsed) || parsed < 0 || parsed > 99) return null;
  return parsed;
}

/**
 * Retorna o ID único que deve ser alternado em Trancar/Ocultar:
 * em servidores fechados usa apenas o cargo base (preservando @everyone bloqueado);
 * em servidores abertos usa @everyone (guildId).
 */
export function resolveToggleTargetId(guildId: string, memberRoleId: string | null): string {
  if (memberRoleId && memberRoleId !== guildId) {
    return memberRoleId;
  }
  return guildId;
}

/**
 * Controla o rate limit oficial do Discord de 2 renomeações a cada 10 minutos por canal.
 */
export class RenameRateLimiter {
  private readonly history = new Map<string, number[]>();

  constructor(
    private readonly maxRenames = 2,
    private readonly windowMs = 10 * 60 * 1_000,
  ) {}

  tryConsume(channelId: string, now = Date.now()): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const timestamps = (this.history.get(channelId) ?? []).filter((ts) => now - ts < this.windowMs);
    if (timestamps.length >= this.maxRenames) {
      this.history.set(channelId, timestamps);
      const oldest = timestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1_000));
      return { allowed: false, retryAfterSeconds };
    }
    timestamps.push(now);
    this.history.set(channelId, timestamps);
    return { allowed: true };
  }

  clear(channelId: string): void {
    this.history.delete(channelId);
  }
}

/**
 * Valida regras de segurança antes de expulsar/bloquear um usuário da sala.
 */
export function canKickTarget(params: {
  actorId: string;
  targetId: string;
  targetIsAdmin: boolean;
  targetIsBot: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.targetId === params.actorId) {
    return { allowed: false, reason: 'Você não pode expulsar a si mesmo.' };
  }
  if (params.targetIsAdmin) {
    return { allowed: false, reason: 'Não é possível expulsar um Administrador.' };
  }
  if (params.targetIsBot) {
    return { allowed: false, reason: 'Para remover bots de música, use o botão Música.' };
  }
  return { allowed: true };
}

/**
 * Calcula quais bots configurados permanecem liberados vs. bloqueados após seleção.
 */
export function computeMusicBotDiff(
  configuredIds: ReadonlyArray<string>,
  selectedAllowedIds: ReadonlyArray<string>,
): { allowedIds: string[]; blockedIds: string[] } {
  const uniqueConfigured = Array.from(new Set(configuredIds));
  const selectedSet = new Set(selectedAllowedIds);

  const allowedIds: string[] = [];
  const blockedIds: string[] = [];

  for (const id of uniqueConfigured) {
    if (selectedSet.has(id)) {
      allowedIds.push(id);
    } else {
      blockedIds.push(id);
    }
  }

  return { allowedIds, blockedIds };
}

/**
 * Constrói o embed Quiet Design e os botões do painel de controle da sala.
 */
export function buildControlPanel(
  room: TempRoom,
  userLimit: number,
  totalMusicBots: number,
  hasMusicRole: boolean,
) {
  const limitLabel = userLimit > 0 ? `${userLimit}` : 'Sem limite';

  const statusParts = [
    `Acesso: **${room.locked ? 'Trancada' : 'Aberta'}**`,
    `Visibilidade: **${room.hidden ? 'Oculta' : 'Visível'}**`,
    `Limite: **${limitLabel}**`,
  ];

  if (totalMusicBots > 0) {
    const blockedCount = room.blockedMusicBotIds.filter((id, idx, arr) => arr.indexOf(id) === idx).length;
    if (blockedCount === 0) {
      statusParts.push('Música: **Liberada**');
    } else if (blockedCount >= totalMusicBots) {
      statusParts.push('Música: **Bloqueada**');
    } else {
      statusParts.push(`Música: **${totalMusicBots - blockedCount}/${totalMusicBots} liberados**`);
    }
  } else if (hasMusicRole) {
    statusParts.push(`Música: **${room.musicAllowed ? 'Liberada' : 'Bloqueada'}**`);
  }

  const embed = new EmbedBuilder()
    .setTitle('ᴄᴏɴᴛʀᴏʟᴇ ᴅᴀ sᴀʟᴀ')
    .setDescription(`Responsável: <@${room.ownerId}>\n${statusParts.join('  ·  ')}`)
    .setColor('#1e1f22');

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tv:rename:${room.channelId}`).setLabel('Renomear').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tv:limit:${room.channelId}`).setLabel('Limite').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tv:lock:${room.channelId}`).setLabel('Trancar / Abrir').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tv:hide:${room.channelId}`).setLabel('Ocultar / Mostrar').setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`tv:allow:${room.channelId}`).setLabel('Permitir').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tv:kick:${room.channelId}`).setLabel('Expulsar').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`tv:transfer:${room.channelId}`).setLabel('Transferir').setStyle(ButtonStyle.Secondary),
  );

  if (totalMusicBots > 0 || hasMusicRole) {
    row2.addComponents(
      new ButtonBuilder()
        .setCustomId(`tv:music:${room.channelId}`)
        .setLabel('Música')
        .setEmoji('🎵')
        .setStyle(ButtonStyle.Secondary),
    );
  }

  return { embeds: [embed], components: [row1, row2] };
}

/**
 * Constrói o seletor granular efêmero de bots de música permitidos/bloqueados na sala.
 */
export function buildMusicSelectorPanel(params: {
  roomId: string;
  bots: Array<{ id: string; name: string }>;
  blockedIds: ReadonlyArray<string>;
}) {
  const { roomId, bots, blockedIds } = params;
  const blockedSet = new Set(blockedIds);
  const cappedBots = bots.slice(0, 25);

  const lines = cappedBots.map((b) =>
    `${blockedSet.has(b.id) ? '🔴' : '🟢'} **${b.name}**`,
  );

  const embed = new EmbedBuilder()
    .setTitle('ʙᴏᴛs ᴅᴇ ᴍᴜ́sɪᴄᴀ ɴᴀ sᴀʟᴀ')
    .setDescription(
      [
        'Marque os bots que podem entrar nesta sala e desmarque os que deseja bloquear:',
        '',
        ...lines,
      ].join('\n'),
    )
    .setColor('#1e1f22');

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tv_music_sel:${roomId}`)
    .setPlaceholder('Selecione os bots permitidos nesta sala...')
    .setMinValues(0)
    .setMaxValues(Math.max(1, cappedBots.length))
    .addOptions(
      cappedBots.map((b) => ({
        label: b.name.slice(0, 100),
        value: b.id,
        default: !blockedSet.has(b.id),
      })),
    );

  const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tv_music_all:allow:${roomId}`)
      .setLabel('Liberar todos')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`tv_music_all:block:${roomId}`)
      .setLabel('Bloquear todos')
      .setStyle(ButtonStyle.Danger),
  );

  return { embeds: [embed], components: [row1, row2] };
}

export const REQUIRED_BOT_PERMISSIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'ViewChannel', label: 'Ver canais' },
  { key: 'ManageChannels', label: 'Gerenciar canais' },
  { key: 'ManageRoles', label: 'Gerenciar cargos' },
  { key: 'SendMessages', label: 'Enviar mensagens' },
  { key: 'EmbedLinks', label: 'Inserir links' },
  { key: 'ReadMessageHistory', label: 'Ver histórico de mensagens' },
  { key: 'Connect', label: 'Conectar' },
  { key: 'Speak', label: 'Falar' },
  { key: 'MoveMembers', label: 'Mover membros' },
  { key: 'DeafenMembers', label: 'Ensurdecer membros' },
];

/**
 * Retorna os nomes legíveis das permissões obrigatórias que faltam no bot.
 */
export function checkMissingPermissions(granted: ReadonlyArray<string>): string[] {
  const grantedSet = new Set(granted);
  if (grantedSet.has('Administrator')) return [];
  return REQUIRED_BOT_PERMISSIONS.filter((p) => !grantedSet.has(p.key)).map((p) => p.label);
}

/**
 * Constrói o painel interativo do /setup (respeitando o limite máximo de 5 ActionRows do Discord).
 */
export function buildSetupPanel(params: {
  config: GuildConfig | null;
  missingPerms: string[];
  musicRoleHierarchyWarning: boolean;
}) {
  const { config, missingPerms, musicRoleHierarchyWarning } = params;

  const triggerText = config?.joinToCreateChannelId
    ? `<#${config.joinToCreateChannelId}>`
    : '*não definido*';
  const musicBotsText =
    config && config.musicBotIds.length > 0
      ? config.musicBotIds.map((id) => `<@${id}>`).join(', ')
      : '*nenhum*';
  const memberRoleText = config?.memberRoleId ? `<@&${config.memberRoleId}>` : '`@everyone`';
  const musicRoleText = config?.musicBotRoleId ? `<@&${config.musicBotRoleId}>` : '*nenhum*';
  const prefixText = `\`${config?.namePrefix ?? '│'}\``;

  const diagnosticLines: string[] = [];
  if (missingPerms.length === 0 && !musicRoleHierarchyWarning) {
    diagnosticLines.push('✅ Permissões e hierarquia OK');
  } else {
    if (missingPerms.length > 0) {
      diagnosticLines.push(`⚠️ Faltam permissões no bot: **${missingPerms.join(', ')}**`);
    }
    if (musicRoleHierarchyWarning) {
      diagnosticLines.push('⚠️ O cargo do bot precisa ficar **acima** do cargo de Bots de Música.');
    }
  }

  const embed = new EmbedBuilder()
    .setTitle('sᴇᴛᴜᴘ — sᴀʟᴀs ᴛᴇᴍᴘᴏʀᴀ́ʀɪᴀs')
    .setColor('#1e1f22')
    .setDescription(
      [
        `**Canal gatilho:** ${triggerText}`,
        `**Bots de música (seleção por sala):** ${musicBotsText}`,
        `**Cargo base (opcional):** ${memberRoleText}`,
        `**Cargo de música (opcional):** ${musicRoleText}`,
        `**Prefixo das salas:** ${prefixText}`,
        '',
        ...diagnosticLines,
      ].join('\n'),
    );

  const rowTrigger = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId('setup:trigger')
      .setPlaceholder('1. Escolher canal de voz gatilho...')
      .setChannelTypes(ChannelType.GuildVoice)
      .setMinValues(1)
      .setMaxValues(1),
  );

  const rowMusicBots = new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId('setup:music_bots')
      .setPlaceholder('2. Selecionar bots de música do servidor...')
      .setMinValues(0)
      .setMaxValues(10),
  );

  const rowMemberRole = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
    new RoleSelectMenuBuilder()
      .setCustomId('setup:member_role')
      .setPlaceholder('3. Cargo base dos membros (opcional — padrão @everyone)')
      .setMinValues(0)
      .setMaxValues(1),
  );

  const rowMusicRole = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
    new RoleSelectMenuBuilder()
      .setCustomId('setup:music_role')
      .setPlaceholder('4. Cargo dos bots de música (opcional)')
      .setMinValues(0)
      .setMaxValues(1),
  );

  const rowActions = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('setup:autocreate')
      .setLabel('Criar canal automaticamente')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('setup:prefix')
      .setLabel('Mudar prefixo')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('setup:clear_roles')
      .setLabel('Limpar opcionais')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [rowTrigger, rowMusicBots, rowMemberRole, rowMusicRole, rowActions],
  };
}
