# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `playz-temp-voice`, please **do not** open a public issue with sensitive details. Instead, use GitHub's private vulnerability reporting or contact the repository maintainer directly.

## Security Best Practices for Self-Hosting

* **Never commit credentials:** Keep `.env`, `config.json`, and `data/` out of version control (all are listed in `.gitignore` and `.dockerignore`).
* **Least privilege:** Never grant `Administrator` to the bot. Use only the documented minimum permissions (`296832016`) and place the bot role below staff roles in Discord's role hierarchy.
* **Token rotation:** If a bot token is ever exposed in logs, chat, or screenshots, immediately reset it in the Discord Developer Portal and redeploy with the updated `BOT_TOKEN`.
