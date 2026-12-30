# Deploying BeliefLoop

One server, one shared workspace, sign-in with Google. The app serves its API and the web client from one origin. PostgreSQL runs beside it. A private `.env` next to `compose.yaml`, which Git ignores, holds what the server needs to start. An Admin sets everything else in the product, and it applies without a restart.

## 1. Register the sign-in at Google

In the [Google Cloud console](https://console.cloud.google.com/auth/clients), in a project of your Google Workspace organization:

1. **Audience:** *Internal*. Then Google itself lets nobody else through. The server checks the domain again in any case.
2. **Data access:** `openid`, `email` and `profile`. Nothing else is asked for, so Google needs no review of the app.
3. **Clients:** create one of the type *Web application*.
4. **Authorized redirect URI:** exactly `<PUBLIC_BASE_URL>/api/auth/google/callback`, for example `https://beliefloop.example.com/api/auth/google/callback`. Scheme, host and port have to match, without a slash at the end. Add one URI per address, for example another one for local work. No authorized JavaScript origin is needed.
5. Keep the client ID and the client secret for the [first setup](#5-first-setup).

## 2. Settings

`cp .env.example .env`, then fill in:

| Variable | | Value |
|---|---|---|
| `PUBLIC_BASE_URL` | required | The origin that people open, such as `https://beliefloop.example.com`. `http` works for `localhost` and `127.0.0.1` only |
| `SESSION_SECRET` | required | At least 32 random characters: `openssl rand -hex 32`. Changing it signs everybody out and ends an open setup |
| `SETTINGS_ENCRYPTION_KEY` | required | At least 32 other random characters. It encrypts the secrets that the database holds. **Keep a copy apart from the backup of the database:** without it every stored secret has to be entered again |
| `BACKGROUND_WORK` | optional | `full`, `reduced` or `off`, the upper bound of what the server does on its own. See [paid work](paid-work.md) |
| `MODEL_ENDPOINT_ALLOWLIST` | optional | Further [addresses of models](#6-set-up-the-workspace) that an Admin may choose, separated by commas |
| `PORT`, `BIND_ADDRESS` | optional | Where the app listens on this machine, `3000` on `127.0.0.1`. Another address is for a reverse proxy on another machine |
| `DATABASE_URL`, `MEMORY_DATABASE_URL` | optional | The two databases, each as a complete connection URI. By default those of the container `db`. See [an external database](#an-external-database) |
| `DATA_DIR` | optional | Folder with the [data](#8-data-and-versions) of the container `db`, `./volumes` |

**Taken over once.** The first start with `SETTINGS_ENCRYPTION_KEY` copies these variables into the settings of the product, if they are set and nothing is stored yet. From then on they have no effect, also after somebody cleared a stored value. The log event `environment_ignored` names those that can be removed.

| Variable | Setting |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOWED_DOMAIN` | The sign-in. All three or none. The domain is compared exactly with the `hd` claim of Google and with the domain of the verified address. Subdomains, alias domains and private accounts are refused |
| `BOOTSTRAP_ADMIN_EMAIL` | Whoever signs in with this address becomes an Admin while there is none |
| `DEEPSEEK_API_KEY` | The key of the default model. With it the server calls a [paid model on its own](paid-work.md). Without one nothing is extracted or investigated, and inputs wait |
| `GITHUB_TOKEN` | Read access to pull requests of private repositories |

There is no default for the domain and no way around the sign-in. If a required setting is missing or wrong, the server starts, answers 503 to every request, stays unhealthy in Compose, and names the setting at `/readyz` and in its log. Meanwhile, and before the first setup, it does nothing on its own: it reads no repository, calls no model and publishes nothing. What waits stays stored and goes on from there.

## 3. HTTPS

Compose publishes the app on `127.0.0.1:3000` by default. Put a reverse proxy with a certificate in front of it, on the same machine. For [Caddy](https://caddyserver.com):

```
beliefloop.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

- The server takes its address from `PUBLIC_BASE_URL` and trusts no `Host` or `X-Forwarded-*` header, so the proxy needs no special rules. It must pass `Cookie`, `Set-Cookie` and `Origin` through, which is the default.
- With an `https` address the session cookie is `Secure`. Cookies are always `HttpOnly` and `SameSite=Lax`.
- Serve the frontend from the same origin. There is no CORS.
- The database of Compose has no port on the machine. Only the app reaches it, as `db:5432` on the network that Docker gives the project. Keep it so. For a look inside: `docker compose exec db psql --username beliefloop`.

Without a domain name, use a tunnel: `ssh -N -L 3000:127.0.0.1:3000 user@server` with `PUBLIC_BASE_URL=http://localhost:3000`.

## 4. Start

```sh
docker compose up --build --wait
curl -fsS http://127.0.0.1:3000/readyz
```

`ready` is true once both databases are migrated and the settings above are complete. `auth.state` is `setup_required` until the first setup is done, and `configured` afterwards. `/readyz` says nothing about Google, GitHub or the model. `GET /api/status` tells signed-in members about the last two.

## 5. First setup

It binds the client at Google, the domain and the first Admin. Two ways lead there:

**With the environment.** Set the four variables of the sign-in in `.env` before the first start. They are taken over, and the person of `BOOTSTRAP_ADMIN_EMAIL` signs in at `PUBLIC_BASE_URL` and becomes the Admin. Remove the variables afterwards. This is the simple way until the screen of the setup exists.

**With a code, over the API.** `docker compose exec app beliefloop setup` prints a code that works once, for half an hour. In one browser: `redeemSetupCode`, `saveSetupSignIn`, `testSetupSignIn`, then open `/api/auth/setup/google` and sign in as the first Admin. Nothing is in use before that sign-in succeeded, and only the named, verified address finishes it. The [operations](api.md#sign-in) wait for their screen at `/setup`. A second code ends the first one, and an installation that is set up accepts none.

**Members** in the workspace menu then shows this person as Admin.

Everybody else of the domain signs in at `PUBLIC_BASE_URL`. An account is created with the first sign-in and starts as a Member. An Admin changes roles and disables accounts with `PATCH /api/members/:memberId`. Disabling ends the sessions at once, and only an Admin enables the account again. The last active Admin of the domain can neither be disabled nor lose the role.

| | Member | Admin |
|---|---|---|
| Read findings, Topics, knowledge and evidence | yes | yes |
| Comment, resolve, retry a resolution | yes | yes |
| Own profile, read state and pins | yes | yes |
| Complete the setup of the workspace | | yes |
| Repositories and documents | read | yes |
| Workspace and groups | read | yes |
| Roles, disabling accounts | | yes |
| Settings, usage, runtime and the pause | | yes |

Nobody creates a Ticket or edits a Belief by hand.

## 6. Set up the workspace

`GET /api/setup` says what is missing. An Admin:

1. submits the team rules as a document marked as guidance. This is recommended, because later findings are compared with it, and can be skipped or done later,
2. adds one or more repositories,
3. completes the setup. One document, one readable repository or existing knowledge is enough, and nothing has to be read before. It happens once for the workspace and says nothing about how good or complete the knowledge is. Later members only get their personal welcome.

**Model.** The page **Models**, at `/settings/models`, leads from a key to an active model. [Model platform](model-platform.md#setting-up-a-model) describes each provider. Paid work starts only after an Admin says so. For the API: `GET /api/settings/models` lists providers, profiles and roles. `testModelProvider` asks a provider for its list of models, which is free, `listProviderModels` reads that list, `setModelCredential` stores a key and `resumePaidCalls` starts the work. The next call uses it, in every process. `resetModelSettings` goes back to what this version comes with and keeps the keys. The [model for the search](model-platform.md#the-model-for-the-search) is chosen there too. It works without a setting.

**Addresses of models.** Keys and prompts go to the official addresses of [DeepSeek, OpenRouter, OpenAI and Alibaba](model-platform.md#providers), which work without a setting, and to those that you list in `MODEL_ENDPOINT_ALLOWLIST`:

```
MODEL_ENDPOINT_ALLOWLIST=https://models.example.com/v1,https://eu.models.example.com/v1
```

An entry is one exact base URL with its path. There are no patterns, and a query or credentials are refused. The case of the host and a slash at the end do not matter. Everything else is refused before a request is made, also `localhost` and private networks, when an Admin changes an address, tests a provider and at each call. A model on your own network needs its entry like any other, such as `http://10.0.0.5:8000/v1`. Over `http` the key and the prompts travel unencrypted, so use it only on a network that you trust. In Compose `localhost` is the container of the app itself. A change of the variable needs a restart. If an address in use is not listed any more, its roles stop with `address_not_approved` until an Admin chooses another one or resets it.

**Pause.** `pausePaidCalls` stops every paid model call, also those of a job that runs, and outlasts a restart. Inputs are still accepted and wait. `resumePaidCalls` goes on where it stopped. See [paid work](paid-work.md).

**Repositories.** Only pull requests that are merged into `main` are collected, and only from the moment the repository is added. **Connect repository** in Data sources offers what the token can read, or takes `owner/name`, with a period of earlier ones and the choice to follow it. **Import a pull request** takes in a single one by its address and follows nothing. For private ones the server needs a fine-grained token with read access to *Pull requests*. An Admin tests and stores it with `testGitHubSettings` and `updateGitHubSettings`. The next request uses it, and repositories that were refused are read again. The CLI can do it too: `docker compose exec app beliefloop sources` lists the commands. Archiving hides a repository and stops its collection, and everything that it brought in stays. If a repository was renamed on GitHub, do not add its new name beside the old one: its pull requests could be read twice.

## 7. If something does not work

| What you see | Reason and remedy |
|---|---|
| `docker compose up --wait` ends with *unhealthy* | `curl http://127.0.0.1:3000/readyz`. `auth.problems` names the setting. Otherwise a database is not reachable: `docker compose logs --tail=100 app db` |
| Google: *redirect_uri_mismatch* | The registered URI is not exactly `<PUBLIC_BASE_URL>/api/auth/google/callback` |
| `auth.state` is `setup_required`, or `signInError=setup_required` | Nobody finished the [first setup](#5-first-setup) |
| Back with `signInError=domain_not_allowed` | The allowed domain is not the primary domain of the account's Google Workspace, or the address has another domain |
| `signInError=expired` | More than ten minutes passed, the page was opened twice, or it was started at another address than `PUBLIC_BASE_URL`, such as `127.0.0.1` in place of `localhost` |
| `signInError=failed` | The log has the event `sign_in_failed` with the `reason`: `provider_unavailable` (the server cannot reach Google), `client_refused` (client ID or secret) or `answer_refused` |
| `signInError=account_disabled` | An Admin disabled the account |
| `signInError=wrong_account` | The setup, a recovery or a replacement names one account, and another one signed in |
| `signInError=settings_changed` | The sign-in was replaced meanwhile. Prepare the change again |
| *The stored client secret of Google cannot be read* at `/readyz` | `SETTINGS_ENCRYPTION_KEY` is another one than before. Nobody new gets in and no work is done, while people with a session go on. Set the key from before, or [recover](#9-another-domain-and-a-lost-admin). The status and the settings name other secrets that have to be entered again |
| A change answers 503 *SETTINGS_ENCRYPTION_KEY is required* | The server has no key. Set it and start again |
| `ERR_POSTGRES_CONNECTION_REFUSED` in the log, and the app exits | `DATABASE_URL` in `.env` names `127.0.0.1` or `localhost`, which is the container of the app itself. For the database of Compose use `db:5432`, as in `.env.example` |
| *Another version of BeliefLoop set this database up* in the log | See [data and versions](#8-data-and-versions) |
| 403 on every write | The browser is at another origin than `PUBLIC_BASE_URL` |
| `BOOTSTRAP_ADMIN_EMAIL is required` or `names a disabled account` at `/readyz` | The sign-in variables of the environment are not taken over yet, and nobody could administer the result. Set the address of the person who becomes an Admin and start again |
| *No active account of the allowed domain is an Admin* | [Recover](#9-another-domain-and-a-lost-admin) |
| Nobody can reach the only Admin | [Another Admin](#9-another-domain-and-a-lost-admin) |
| The Inbox is empty | That is no proof that all is well. `GET /api/status` tells apart: no source, no model key, work that waits, a failure, and finished work without a finding. Pull requests from before the registration need a backfill. A question waits about ten minutes for its review |
| A repository brings nothing | Its state in `GET /api/integrations/github/repositories`: access refused, disabled, paused by a rate limit, or nothing was merged since it was added. `degraded` means that it works and that single pull requests failed: `GET …/pull-requests?state=failed` lists them, and an Admin retries them |

## 8. Data and versions

Before production every installation starts empty. There is no upgrade from an earlier version. The first start sets both databases up, and a restart keeps all data.

**Where the data is.** In `volumes/` beside `compose.yaml`, which Git ignores. `docker compose down` and `up` keep it, also with `--volumes`.

| Folder | Content |
|---|---|
| `volumes/db/data` | PostgreSQL with both databases, Core and Memory |

To move or copy the folder, stop the stack with `docker compose down` first, because a copy of a running database can be broken. On Linux the files belong to the user of the database in the container, so this needs `sudo`. Keep the `.env` with it: without its `SETTINGS_ENCRYPTION_KEY` the stored secrets cannot be read.

**Backup.** `docker compose exec -T db pg_dump --username beliefloop --format custom beliefloop > beliefloop.dump`. It belongs to the version that wrote it. The Memory database needs none, because the server builds it again from this one.

**Restore.** Stop the app with `docker compose stop app`. Create the Core database again and read the backup into it, then build the index from it and start:

```
docker compose exec -T db dropdb --username beliefloop --force beliefloop
docker compose exec -T db createdb --username beliefloop beliefloop
docker compose exec -T db pg_restore --username beliefloop --dbname beliefloop < beliefloop.dump
docker compose run --rm app beliefloop rebuild-memory
docker compose up --wait
```

`dropdb` deletes what was committed after the backup. The server notices an index of another history by itself in almost every case, and `rebuild-memory` makes it certain. It embeds every Belief again, which costs money with a remote embedding.

**"Another version of BeliefLoop set this database up, and this version cannot read or upgrade it. Nothing was changed."** The server found a database that an earlier or another version created. It changed and deleted nothing. If that is the Core database, the server does not start. If it is only the Memory database, the server starts without it, the log has `memory_unavailable`, and `/readyz` stays at 503. Two ways lead on:

- *Start empty and keep the old data.* `docker compose down`, rename the folder `volumes`, for example to `volumes-old`, then `docker compose up --build --wait`. Docker creates a new folder, and the old one stays. Then do the [first setup](#5-first-setup).
- *Keep working with the old data.* Run the version that wrote it.

Nothing is ever deleted automatically. To delete all data for good, run `docker compose down` and delete `volumes/`.

### An external database

It needs PostgreSQL 17 or newer with the extensions `vector` and `pg_trgm`. Tested with 18 and pgvector 0.8.3. Connect directly or through a pooler that keeps sessions, because the app holds locks and settings of a session.

1. Create two empty databases that belong to the user of the app. That user needs no other privilege if an administrator [installs the extensions](architecture.md#persistence-boundary) in the Memory database.
2. Put the whole URI of each into `.env`, with every parameter that your server needs, such as `sslmode`, `application_name` or `options`. The app passes them on. Single quotes keep Compose from reading a `$`, and special characters of the password are percent-encoded:

   ```
   DATABASE_URL='postgres://user:password@postgres.example.com:5432/beliefloop?sslmode=require'
   MEMORY_DATABASE_URL='postgres://user:password@postgres.example.com:5432/beliefloop_memory?sslmode=require'
   ```

3. `docker compose up --build --wait --no-deps app` starts the app without the container `db`.

Nothing is copied from one database to another. A PostgreSQL on this machine itself is not `localhost` for the app, but the address of the machine in your network. Backups are then yours.

## 9. Another domain and a lost Admin

**Another client at Google.** An Admin prepares it with `prepareSignInSettings`, tests it, and activates it by signing in with it as the same account. Everybody uses the present one until then, and a failure changes nothing.

**Another domain.** The same steps, if the account of the Admin moved to the new domain at Google. Otherwise recover, as below, with an address of the new domain. Either way everybody of the old domain is signed out, Admins included, for good: going back later brings no session back. Their accounts and everything that they wrote stay under their names, but they cannot enter and do not count as Admins.

**Somebody left.** An Admin disables the account here, which ends its sessions at once. Disabling it only at Google leaves a session of at most seven days.

**Nobody can sign in, or the only Admin cannot be reached.** Whoever runs the server creates a recovery code. It cannot be created over HTTP:

```sh
docker compose exec app beliefloop setup --recover
```

Then the steps of the [first setup](#5-first-setup) with a code, with the client, the domain and the address of the person who takes over. That person becomes an Admin with the sign-in that ends the recovery. The present sign-in stays in use until then. The new Admin then disables the old account or makes it a Member. Until a screen exists, these steps need requests from the console of one browser at `PUBLIC_BASE_URL`:

```js
const send = (method, path, body) => fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(answer => answer.json())
await send("POST", "/api/auth/setup/code", { code: "…" })
await send("PUT", "/api/auth/setup/sign-in", { clientId: "…", clientSecret: { action: "replace", value: "…" }, allowedDomain: "example.com", adminEmail: "…@example.com" })
await send("POST", "/api/auth/setup/sign-in/test", {})
location.href = "/api/auth/setup/google?returnTo=/"
```

## 10. For the frontend

- **Contract:** [openapi/](../openapi/README.md) in the repository, or `GET /api/openapi.json` of a running server. It needs no session.
- **Development server:** `PUBLIC_BASE_URL=http://localhost:5173` on the backend, and `<that>/api/auth/google/callback` as a redirect URI at Google. The dev server passes `/api` on to the backend, so that the browser sees one origin:

  ```ts
  // vite.config.ts
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:3000", changeOrigin: true } } }
  ```

- **Without Google:** `bun run dev:fixtures` in `backend/` serves every operation with invented data and simulated members. See the [frontend handoff](frontend-handoff.md).
