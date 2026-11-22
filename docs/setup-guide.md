# Setup Guide

Complete walkthrough for creating your Discord application, deploying `playz-temp-voice` with Docker or Portainer, and configuring your server.

---

## 1. Create the Discord Application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Go to the **Bot** tab:
   * Click **Reset Token** and save the token securely (never commit it to Git).
   * You do **not** need to enable any **Privileged Gateway Intents**.
3. Go to **OAuth2 → URL Generator**:
   * Under **Scopes**, select **`bot`** and **`applications.commands`**.
   * Under **Bot Permissions**, select **only** these 10 permissions (do **not** select `Administrator`):
     * **General:** `View Channels`, `Manage Channels`, `Manage Roles`
     * **Text:** `Send Messages`, `Embed Links`, `Read Message History`
     * **Voice:** `Connect`, `Speak`, `Move Members`, `Deafen Members`
   * *(Shortcut: the resulting permissions integer is `296832016`.)*
4. Open the generated URL and authorize the bot on your server.
5. In Discord (**Server Settings → Roles**), drag the bot's role **below** your staff/admin roles and **above** member and music bot roles.

---

## 2. Deploy the Container

### Option A — Docker Compose

```bash
cp .env.example .env
# Set BOT_TOKEN=... inside .env

docker compose up -d --build
```

### Option B — Portainer (Stack)

1. Build the image on your host (`docker build -t playz-temp-voice:latest .`), supporting both `amd64` and `arm64` hosts.
2. In Portainer, go to **Stacks → Add stack** (`playz-temp-voice`) and paste:

```yaml
services:
  bot:
    image: playz-temp-voice:latest
    container_name: playz-temp-voice
    restart: unless-stopped
    environment:
      - BOT_TOKEN=${BOT_TOKEN}
    volumes:
      - playz_data:/app/data

volumes:
  playz_data:
```

3. Add `BOT_TOKEN` under **Environment variables** and deploy.

---

## 3. Configure in Discord (`/setup`)

Run **`/setup`** in a staff/admin channel (add `fixar_painel: true` if you want the setup panel to remain visible in a private staff channel):

1. **Trigger channel (`1. Escolher canal de voz gatilho...`):** Pick an existing voice channel or click **Criar canal automaticamente** to create a category and `│ Criar sala`.
2. **Music bots (`2. Selecionar bots de música do servidor...`):** Select the individual music bot accounts available in your server so room owners can allow or block each bot per room.
3. **Base member role (`3. Cargo base dos membros`):** Optional. Select your base member role if `@everyone` is hidden from voice channels on your server.
4. **Music bot role (`4. Cargo dos bots de música`):** Optional. Used as fallback toggle and auto-deafen matcher.
5. **Prefix (`Mudar prefixo`):** Optional room name prefix (defaults to `│`).

Confirm the diagnostic line reads **`✅ Permissões e hierarquia OK`**. Run **`/status`** at any time to verify configuration and active rooms.
