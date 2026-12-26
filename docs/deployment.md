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
| `BOOTSTRAP_ADMIN_EMAIL` | required until there is an Admin | An address of `GOOGLE_ALLOWED_DOMAIN`. Whoever signs in with it becomes an Admin while no active account of the domain is one. Nobody else does, whoever comes first. Once there is an Admin it is optional and changes nothing |
| `DEEPSEEK_API_KEY` | optional | Without it nothing is extracted or investigated, and inputs wait. With it the server calls a [paid model on its own](paid-work.md) |
| `GITHUB_TOKEN` | optional | Read access to pull requests of private repositories |
| `BACKGROUND_WORK` | optional | `full`, `reduced` or `off`, see [paid work](paid-work.md) |
| `PORT`, `DB_PORT` | optional | Ports on this machine, 3000 and 54320 |

There is no default for the domain and no way around the sign-in. If a setting is missing or wrong, the server starts, answers 503 to every request, stays unhealthy in Compose, and names the setting at `/readyz` and in its log. Meanwhile it does nothing on its own: it reads no repository, calls no model and publishes nothing, also with a model key. What waits stays stored. Correct the setting and start again (`docker compose up --wait`), and it goes on from there.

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

`ready` is true once both databases are migrated, the sign-in is configured, and there is an Admin or the address of the first one. `/readyz` says nothing about Google, GitHub or the model. `GET /api/status` tells signed-in members about the last two.

## 5. First sign-in

1. Open `PUBLIC_BASE_URL` with the account of `BOOTSTRAP_ADMIN_EMAIL`. Until the product screens exist, use `/harness`, or navigate to `/api/auth/google/login?returnTo=/harness`. Check in `GET /api/session` that `member.role` is `admin`.
2. Everybody else of the domain signs in the same way. An account is created with the first sign-in and starts as a Member.
3. An Admin changes roles and disables accounts with `PATCH /api/members/:memberId`. Disabling ends the sessions at once, and only an Admin enables the account again. The last active Admin of the domain can neither be disabled nor lose the role.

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

1. submits the team rules as a document marked as guidance. This is recommended, because later findings are compared with it, and can be skipped or done later,
2. adds one or more repositories,
3. completes the setup. One document, one readable repository or existing knowledge is enough, and nothing has to be read before. It happens once for the workspace and says nothing about how good or complete the knowledge is. Later members only get their personal welcome.

Reading the inputs needs the model key.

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
| `BOOTSTRAP_ADMIN_EMAIL is required` or `names a disabled account` at `/readyz` | No active account of the domain is an Admin. Set the address of the person who becomes one, start again, and let them sign in |
| Nobody can reach the only Admin | [Another Admin](#9-another-domain-and-a-lost-admin) |
| The Inbox is empty | That is no proof that all is well. `GET /api/status` tells apart: no source, no model key, work that waits, a failure, and finished work without a finding. Pull requests from before the registration need a backfill. A question waits about ten minutes for its review |
| A repository brings nothing | Its state in `GET /api/integrations/github/repositories`: access refused, disabled, paused by a rate limit, or nothing was merged since it was added. `degraded` means that it works and that single pull requests failed: `GET …/pull-requests?state=failed` lists them, and an Admin retries them |

## 8. Upgrading

`git pull`, add the new settings to `.env`, then `docker compose up --build --wait`. Migrations run at the start and only add. Never use `docker compose down --volumes`: it deletes the data. Take a copy first: `docker compose exec -T db pg_dump --username beliefloop --format custom beliefloop > beliefloop.dump`.

From a version without a sign-in: the settings of the sign-in are new, `BOOTSTRAP_ADMIN_EMAIL` included. A start without them is unhealthy, lets nobody in and does no work until they are set. What the preset members wrote stays under their names. No account takes it over, also not one with the same name, and read state and pins start empty. Sources that were read are not read again. Keep `workspace.yaml`: it holds the names of the preset members.

## 9. Another domain and a lost Admin

**Another domain.** Change `GOOGLE_ALLOWED_DOMAIN`, and with it `BOOTSTRAP_ADMIN_EMAIL` to an address of the new domain, then start again. `SESSION_SECRET` can stay. The start signs out everybody of the old domain, Admins included, for good: going back later brings no session back. Their accounts and everything that they wrote stay under their names, but they cannot enter and do not count as Admins. If the person of the new address was there before, the account stays the same one.

**Somebody left.** An Admin disables the account here, which ends its sessions at once. Disabling it only at Google leaves a session of at most seven days.

**The only Admin cannot be reached.** While that account is active, `BOOTSTRAP_ADMIN_EMAIL` changes nothing, so an operator makes somebody else an Admin in the database. An address is no safe way to name an account: an address can move to another person, who then has an account of their own. Use the ID.

1. The person who takes over signs in once, so that there is an account. Let them tell you the ID that they see: `member.id` in `GET /api/session`.
2. Look at the accounts and compare ID, name, address and last sign-in. The account must be active and of the allowed domain:

   ```sh
   docker compose exec db psql --username beliefloop --command \
     "select id, email, coalesce(display_name, google_name) as name, role, disabled_at, last_signed_in_at from members order by last_signed_in_at desc"
   ```

3. Change that one account. The statement changes nothing if the account is disabled, and the transaction ends in an error unless it is exactly one:

   ```sh
   docker compose exec -T db psql --username beliefloop --set ON_ERROR_STOP=1 --set id='member-…' <<'SQL'
   begin;
   with changed as (
     update members set role = 'admin'
     where id = :'id' and disabled_at is null
     returning id
   )
   select 1 / (case when count(*) = 1 then 1 else 0 end) as accounts_changed from changed;
   select id, email, role, disabled_at from members where id = :'id';
   commit;
   SQL
   ```

   It prints `accounts_changed` 1 and the account with the role `admin`. `division by zero` means that no active account has this ID, and nothing was changed.
4. The person reloads the page. `GET /api/session` now says `"role": "admin"`. If the server had refused everything because there was no Admin, start it again: `docker compose restart app`.
5. The new Admin disables the old account, or makes it a Member.

## 10. For the frontend

- **Contract:** [openapi/](../openapi/README.md) in the repository, or `GET /api/openapi.json` of a running server. It needs no session.
- **Development server:** `PUBLIC_BASE_URL=http://localhost:5173` on the backend, and `<that>/api/auth/google/callback` as a redirect URI at Google. The dev server passes `/api` on to the backend, so that the browser sees one origin:

  ```ts
  // vite.config.ts
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:3000", changeOrigin: true } } }
  ```

- **Without Google:** `bun run dev:fixtures` serves every operation with invented data and simulated members. See the [frontend handoff](frontend-handoff.md).
