# Contributing to playz-temp-voice

Thank you for your interest in contributing! Please keep the codebase minimal, lightweight, and dependency-free beyond `discord.js` and `dotenv`.

## Local Setup

1. Ensure **Node.js >= 22.5** is installed (required for native `node:sqlite`).
2. Fork and clone the repository:
   ```bash
   npm ci
   ```
3. Configure `.env` from `.env.example` with a test bot token if running live against a sandbox Discord server.

## Development Commands

```bash
npm run dev     # Run directly with tsx
npm run build   # Compile TypeScript (strict mode) to dist/
npm test        # Run Vitest unit tests
```

## Pull Request Guidelines

* Keep changes focused and modular inside `src/` (`store.ts`, `panel.ts`, `rooms.ts`, `index.ts`).
* Add or update unit tests in `tests/core.test.ts` for any pure policy or persistence changes.
* Never commit `.env`, `config.json`, `data/`, or any Discord tokens/IDs.
* Verify both `npm run build` and `npm test` pass before opening a pull request.
