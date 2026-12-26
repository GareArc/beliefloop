# Deploying BeliefLoop

One server, one shared workspace, sign-in with Google. The app serves its API and the web client from one origin. PostgreSQL runs beside it. Everything is configured in a private `.env` next to `compose.yaml`, which Git ignores.

## 1. Register the sign-in at Google

In the [Google Cloud console](https://console.cloud.google.com/auth/clients), in a project of your Google Workspace organization:

1. **Audience:** *Internal*. Then Google itself lets nobody else through. The server checks the domain again in any case.
2. **Data access:** `openid`, `email` and `profile`. Nothing else is asked for, so Google needs no review of the app.
3. **Clients:** create one of the type *Web application*.
4. **Authorized redirect URI:** exactly `<PUBLIC_BASE_URL>/api/auth/google/callback`, for example `https://beliefloop.example.com/api/auth/google/callback`. Scheme, host and port have to match, without a slash at the end. Add one URI per address, for example another one for local work. No authorized JavaScript origin is needed.
5. Copy the client ID and the client secret into `.env`.

## 2. Settings

`cp .env.example .env`, then fill in:

| Variable | | Value |
|---|---|---|
| `GOOGLE_CLIENT_ID` | required | From the client |
| `GOOGLE_CLIENT_SECRET` | required | From the client |
| `GOOGLE_ALLOWED_DOMAIN` | required | The Google Workspace domain, such as `example.com`. It is compared exactly with the `hd` claim of Google and with the domain of the verified address. Subdomains, alias domains and private accounts are refused |
| `PUBLIC_BASE_URL` | required | The origin that people open, such as `https://beliefloop.example.com`. `http` works for `localhost` and `127.0.0.1` only |
| `SESSION_SECRET` | required | At least 32 random characters: `openssl rand -hex 32`. Changing it signs everybody out |
| `BOOTSTRAP_ADMIN_EMAIL` | recommended | Whoever signs in with this address becomes an Admin while there is no active one. Without it nobody can connect sources or manage members |
| `DEEPSEEK_API_KEY` | optional | Without it nothing is extracted or investigated, and inputs wait. With it the server calls a [paid model on its own](paid-work.md) |
| `GITHUB_TOKEN` | optional | Read access to pull requests of private repositories |
| `BACKGROUND_WORK` | optional | `full`, `reduced` or `off`, see [paid work](paid-work.md) |
| `PORT`, `DB_PORT` | optional | Ports on this machine, 3000 and 54320 |

There is no default for the domain and no way around the sign-in. If a setting is missing or wrong, the server starts, answers 503 to every request, stays unhealthy in Compose, and names the setting at `/readyz` and in its log.

## 3. HTTPS

Compose publishes the app on `127.0.0.1:3000` only. Put a reverse proxy with a certificate in front of it, on the same machine. For [Caddy](https://caddyserver.com):

```
beliefloop.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

- The server takes its address from `PUBLIC_BASE_URL` and trusts no `Host` or `X-Forwarded-*` header, so the proxy needs no special rules. It must pass `Cookie`, `Set-Cookie` and `Origin` through, which is the default.
- With an `https` address the session cookie is `Secure`. Cookies are always `HttpOnly` and `SameSite=Lax`.
- Serve the frontend from the same origin. There is no CORS.
- Do not publish the port of the database.

Without a domain name, use a tunnel: `ssh -N -L 3000:127.0.0.1:3000 user@server` with `PUBLIC_BASE_URL=http://localhost:3000`.

## 4. Start

```sh
docker compose up --build --wait
curl -fsS http://127.0.0.1:3000/readyz
```

`ready` is true once both databases are migrated and the sign-in is configured. `/readyz` says nothing about Google, GitHub or the model. `GET /api/status` tells signed-in members about the last two.

## 5. First sign-in

1. Open `PUBLIC_BASE_URL` with the account of `BOOTSTRAP_ADMIN_EMAIL`. Until the product screens exist, use `/harness`, or navigate to `/api/auth/google/login?returnTo=/harness`. Check in `GET /api/session` that `member.role` is `admin`.
2. Everybody else of the domain signs in the same way. An account is created with the first sign-in and starts as a Member.
3. An Admin changes roles and disables accounts with `PATCH /api/members/:memberId`. Disabling ends the sessions at once. The last active Admin can neither be disabled nor lose the role.

| | Member | Admin |
|---|---|---|
| Read findings, Topics, knowledge and evidence | yes | yes |
| Comment, resolve, retry a resolution | yes | yes |
| Own profile, read state and pins | yes | yes |
| Complete the setup of the workspace | | yes |
| Repositories and documents | read | yes |
| Roles, disabling accounts | | yes |

Nobody creates a Ticket or edits a Belief by hand.

## 6. Set up the workspace

`GET /api/setup` says what is missing. An Admin:

1. submits the team rules as a document marked as guidance,
2. adds one or more repositories,
3. waits until the first inputs are read, which needs the model key,
4. completes the setup. One document, one readable repository or existing knowledge is enough for that, and it happens once for the workspace. Later members only get their personal welcome.

**Repositories.** Only pull requests that are merged into `main` are collected, and only from the moment the repository is added. Bring in earlier ones with a backfill and a start date. There is no picker: enter `owner/name`. For private ones the server needs `GITHUB_TOKEN`, a fine-grained token with read access to *Pull requests*, which is read at the start only. After you correct a token, restart and let an Admin check the access again, which also ends a pause. The CLI can do it too: `docker compose exec app bun dist/main.js sources` lists the commands. Archiving hides a repository and stops its collection, and everything that it brought in stays. If a repository was renamed on GitHub, do not add its new name beside the old one: its pull requests could be read twice.

## 7. If something does not work

| What you see | Reason and remedy |
|---|---|
| `docker compose up --wait` ends with *unhealthy* | `curl http://127.0.0.1:3000/readyz`. `auth.problems` names the setting. Otherwise a database is not reachable: `docker compose logs --tail=100 app db` |
| Google: *redirect_uri_mismatch* | The registered URI is not exactly `<PUBLIC_BASE_URL>/api/auth/google/callback` |
| Back with `signInError=domain_not_allowed` | `GOOGLE_ALLOWED_DOMAIN` is not the primary domain of the account's Google Workspace, or the address has another domain |
| `signInError=expired` | More than ten minutes passed, the page was opened twice, or it was started at another address than `PUBLIC_BASE_URL`, such as `127.0.0.1` in place of `localhost` |
| `signInError=failed` | The log has the event `sign_in_failed` with the `reason`: `provider_unavailable` (the server cannot reach Google), `client_refused` (client ID or secret) or `answer_refused` |
| `signInError=account_disabled` | An Admin disabled the account |
| 403 on every write | The browser is at another origin than `PUBLIC_BASE_URL` |
| Nobody is an Admin | Set `BOOTSTRAP_ADMIN_EMAIL`, restart, and sign in again with that account |
| The Inbox is empty | That is no proof that all is well. `GET /api/status` tells apart: no source, no model key, work that waits, a failure, and finished work without a finding. Pull requests from before the registration need a backfill. A question waits about ten minutes for its review |
| A repository brings nothing | Its state in `GET /api/integrations/github/repositories`: access refused, disabled, paused by a rate limit, or nothing was merged since it was added |

## 8. Upgrading

`git pull`, add the new settings to `.env`, then `docker compose up --build --wait`. Migrations run at the start and only add. Never use `docker compose down --volumes`: it deletes the data. Take a copy first: `docker compose exec -T db pg_dump --username beliefloop --format custom beliefloop > beliefloop.dump`.

From a version without a sign-in: the five required settings are new, so the first start without them is unhealthy and nobody gets in. The server works on in the background all the same: it reads enabled repositories and calls the paid model. Set them before you start it, or set `BACKGROUND_WORK=off` and leave out `DEEPSEEK_API_KEY` until then. What the preset members wrote stays under their names. No account takes it over, also not one with the same name, and read state and pins start empty. Sources that were read are not read again. Keep `workspace.yaml`: it holds the names of the preset members.

**Another domain.** The domain is checked at the sign-in only. When you change `GOOGLE_ALLOWED_DOMAIN`, change `SESSION_SECRET` too, or the sessions of the old domain last up to seven days. An Admin of the old domain still counts as the active one, so make the new one an Admin in the database, as below. A person whom Google Workspace disables keeps the session for up to seven days, unless an Admin disables the account here.

If the only Admin has left, an operator sets the role in the database: `docker compose exec db psql --username beliefloop --command "update members set role = 'admin' where email = 'someone@example.com'"`. The new Admin then disables the old account.

## 9. For the frontend

- **Contract:** [openapi/](../openapi/README.md) in the repository, or `GET /api/openapi.json` of a running server. It needs no session.
- **Development server:** `PUBLIC_BASE_URL=http://localhost:5173` on the backend, and `<that>/api/auth/google/callback` as a redirect URI at Google. The dev server passes `/api` on to the backend, so that the browser sees one origin:

  ```ts
  // vite.config.ts
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:3000", changeOrigin: true } } }
  ```

- **Without Google:** `bun run dev:fixtures` serves every operation with invented data and simulated members. See the [frontend handoff](frontend-handoff.md).
