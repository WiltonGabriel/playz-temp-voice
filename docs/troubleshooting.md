# Troubleshooting

## `403 Missing Permissions` when creating or locking rooms

* Ensure the bot has **all 10 required permissions** (`296832016`), especially **`Manage Roles`** (*Edit Channel Permissions* in Discord API requires `MANAGE_ROLES` even when `Manage Channels` is enabled) and **`Speak`**.
* Check category permissions: if the category explicitly denies `View Channel`, `Connect`, `Manage Channels`, or `Manage Roles` for `@everyone`, add an explicit allow overwrite for the bot's role on that category.
* Run `/setup` or `/status` to see the exact list of missing permissions.

---

## Bot does not appear online in a channel or cannot create rooms

* In private/closed servers where `@everyone` has `View Channel: Deny`, grant the bot's role **`View Channel`** on the commands channel and **`View Channel` + `Connect`** on the temporary rooms category.

---

## Lock / Hide buttons do not block members from joining

* Your server likely uses a base member role (for example, `Member` / `Player`) instead of `@everyone` for channel access.
* Open `/setup` and select that base role in **`3. Cargo base dos membros`**. The bot will toggle permissions on that role while keeping `@everyone` locked.

---

## Room rename stops working for a few minutes

* Discord enforces a strict per-channel rate limit of **2 channel name/topic changes every 10 minutes**.
* The bot tracks this limit locally (`RenameRateLimiter`) and tells you how many seconds remain before renaming again.

---

## Music bots are not blocked or auto-deafened

* Verify that the music bot role does **not** have `Administrator` enabled (Discord ignores channel `Connect: Deny` overwrites for administrators).
* Ensure the `playz-temp-voice` bot role is positioned **above** the music bot role(s) in **Server Settings → Roles**.
* Confirm `Deafen Members` is enabled on the bot for auto-deafen to work.

---

## Docker permission error (`EACCES`) on `/app/data`

* Use a named Docker volume (`playz_data:/app/data`, as configured in `docker-compose.yml`) rather than an uninitialized host directory owned by `root`, since the container runs securely as the non-root `node` user.
