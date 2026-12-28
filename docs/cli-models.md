# Command-line tools as models

A generation role can be answered by a vendor's own command-line tool on the server, under the plan of a person's account, instead of an API with a key. BeliefLoop stays in control: the tool gets one request, answers it, and runs nothing. Embeddings cannot use one.

| Tool | Checked version | State |
|---|---|---|
| **Claude Code** | 2.1.358 | Can be selected for every role, in a workspace with **one active member**. It is part of the image |
| **Codex** | 0.180.0 | **Refused.** The driver works, but the tool [cannot keep the limits](#what-each-tool-can-do). Not in the image |
| **Antigravity** | 1.6.4 | **Refused**, for the same reason and because of its terms. Not in the image |

A profile with a refused driver stops the start if something selects it. Nothing else ever answers in the place of a tool.

**What was proven.** The real Linux x64 binary of Claude Code ran in the image against a simulated vendor with an invented login. **No call to a real account was made yet**, so whether a real answer, a real plan and a renewed login work is open.

## Before you start

- **Whose account.** The login belongs to the one person who uses the workspace. Every prompt goes to the vendor under that account and its data settings. Anthropic [does not allow](https://code.claude.com/docs/en/legal-and-compliance) a Free, Pro, Max or Ultra login to serve other people. So the server counts the active accounts before each call and refuses once there is a second one. Then go back to an API.
- **What it costs.** Calls count against the limits of the plan. Turn **extra usage** off for the account, or calls beyond the plan are billed. The server ends a call that reports extra usage, but that one call may already have been billed. It refuses a login with an API key or a token. A plan has no price for each token, so the cost stays unknown and is not shown as 0.
- **What the server does on its own.** [Background work](paid-work.md) can use up the plan of a person quickly. Start with one role and `BACKGROUND_WORK=reduced`.
- **Whether you may install it.** The image is for your own server. Its build downloads Claude Code from the vendor and leaves the file as it is, with its licence note. Do not publish or pass on that image before you checked the terms of the vendor for it.

## Set it up

1. In [models.yaml](../models.yaml), take the comment mark off the example profile. The installation stands there already.

   ```yaml
   profiles:
     claude: { adapter: cli, driver: claude-code, model: claude-sonnet-5-6 }
   installations:
     claude-code: { driver: claude-code, executable: /opt/beliefloop/claude-code/claude, home: /var/lib/beliefloop/claude-code }
   roles:
     skeptic: claude
   ```

   `model` is a full model ID, because a short name could change its meaning. Without the entry in `roles`, an Admin assigns the profile with `updateModelSettings`.
2. `docker compose up --build --wait`
3. Sign in, inside of the container. The tool prints an address. Open it in your browser, sign in, and paste the code that you get:

   ```sh
   docker compose exec app bun dist/main.js model-account login claude-code
   docker compose exec app bun dist/main.js model-account status claude-code
   ```
4. `docker compose restart app`. Work that had stopped for want of a login goes on only then.

| | |
|---|---|
| **Sign out** | `docker compose exec app bun dist/main.js model-account logout claude-code`, then restart |
| **Revoke** | Signing out removes the login from the server and asks the vendor to end it. If it says that this was not confirmed, or if the server is lost, end it in the [settings of the account](https://claude.ai/settings/claude-code) |
| **Go back to an API** | Take the role out of `roles`, or assign another profile. Nothing else depends on it, and no data changes |

An Admin can assign such a profile to a role. Nobody can change over HTTP what it runs, its account, its model or its limits.

**Codex and Antigravity** have the same form, and stop the start at present: `{ adapter: cli, driver: codex, model: gpt-5.5 }` and `{ adapter: cli, driver: antigravity, model: <id> }`, each with an entry under `installations`. Codex signs in with `model-account login`, which shows a code for its page. Antigravity has no command for that.

## The image

- `docker compose up --build` builds the target `bundled`, with every tool in the first table that can be selected. **`APP_TARGET=api`** in `.env` builds without any and downloads none.
- Each architecture, amd64 and arm64, has its own file with a fixed SHA-256 digest in the [Dockerfile](../Dockerfile). Another file ends the build. So does any other architecture, at the missing stage `claude-code-<architecture>`.
- The tools lie in `/opt/beliefloop`. Root owns them and the server can only run them. Nothing is installed or updated while the server runs.
- **Logins** are in the volume `cli-accounts` at `/var/lib/beliefloop`, open to the user of the server only, and nowhere else: not in the image, the database, a backup of it or a log. Whoever can read the volume can use the account. Never mount your own home directory instead.
- **Another version.** The server runs only a version that stands in the driver, because options and output change between versions. To take a new one: change the addresses and digests in the Dockerfile after comparing the file with the `integrity` that the registry names, change `versions` in the [driver](../src/infrastructure/models/cli/claude-code.ts), and run `bun run smoke:cli-image`. To go back, build the earlier commit. The login stays.

## What each tool can do

From the requests that the real binaries sent to a simulated vendor. **Bold** is what decides.

| | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Tools of its own in a request | None | **`message_user` stays** | **`manage_task` stays** |
| Requests in one call | One, held by its budget option | One, by an option "under development". **Two after an answer 401** | **No limit.** 13 after one refused tool |
| `maxOutputTokens` | Sent as `max_tokens` | **Never sent.** A longer answer is refused afterwards | **Always 65,536** |
| Kind of login | Told without a request | Told without a request | **Not told** |
| Streamed text | Yes | Yes | Yes |
| Tokens | With cache | With cache and reasoning | With cache and reasoning |
| Terms | One person's own use | Not for hosted services | **Not behind another agent loop** |

Terms: [Anthropic](https://code.claude.com/docs/en/legal-and-compliance), [Codex app server](https://developers.openai.com/codex/app-server), [Antigravity](https://antigravity.google/terms). They change, so read them yourself.

## How a call runs

- **Before.** The tool is checked anew: its version, its kind of login, its directories and the number of members. What is wrong is told before the call takes a place in the budget.
- **One process for each call**, without a shell, in an empty directory that is removed afterwards. It gets the prompt on its input, never as an argument, and none of the server's environment. So it gets no proxy settings either.
- **Tools** of the role go into the text, and the tool answers with one JSON object: the output or proposed calls. The gateway checks both against their schemas, and the Harness runs the calls as always. A faulty answer is `malformed_output`, and the role may repair it as with every other model.
- **Limits.** 10 minutes, 8 MiB for a line, 64 MiB of output, 1 MiB of diagnostics, and the `concurrentCalls` of the process. A stop or a limit ends the tool and everything it started.
- **Counting.** One call is one request, because the options of the tool make it so and not by assumption. If a second request is seen all the same, the tool is ended, the call fails, and the second one is counted too, with unknown tokens. Tokens that the vendor did not report stay unknown.
- **No repetition.** A failed call is never sent again by itself, because the first one may have reached the vendor.
- **Diagnostics** hold fixed texts. What a tool prints is never logged or shown, because it can hold a prompt or an account.

## If something does not work

`problem` in `getModelSettings` is `installation_unavailable`, and the log has `command_line_model_unavailable` with the reason:

| Reason | What to do |
|---|---|
| Not signed in, or not with a subscription | `model-account login`, then restart |
| More than one active member | Assign an API profile, or disable the other account |
| Not installed where models.yaml says | The image was built with `APP_TARGET=api`, or the path is wrong |
| Only another version was checked | Build the image again. Do not install the tool by hand |
| Other users can open the directory | `chmod 700` on it |

During a call: "The limit … is used up for now" waits for the vendor. The work fails like with any API that does not answer, and its attempts are limited. "Another model answered" means that the account does not have the model of the profile.

## Checks

| Command | What it does | Calls a real account |
|---|---|---|
| `bun test tests/unit/models` | All three drivers with simulated tools, also through the real Investigator, extraction and assistant. Part of CI | No |
| `bun run smoke:cli-image` | Builds the image and checks the real Claude Code in it without a network, then start, login, a new container, a change of the image and signing out. By hand | No, with an invented login |
| `bun run smoke:cli <tool> <executable> <directory> <model>` | Checks an installation and its login | No |
| The same with `--spend-quota` | Three small calls: a tool call, a structured answer and a streamed text. **Only the owner of the account decides that** | **Yes** |

The last two in the image, with the login of the running stack:

```sh
docker run --rm --init --volume beliefloop_cli-accounts:/var/lib/beliefloop \
  $(for path in src contracts scripts tests tsconfig.json; do echo "--volume $PWD/$path:/app/$path:ro"; done) \
  beliefloop-app bun scripts/smoke-cli.ts claude-code /opt/beliefloop/claude-code/claude /var/lib/beliefloop/claude-code claude-sonnet-5-6
```

## Known limits

- No live evidence yet, and the arm64 image was built up to the verified download but not run.
- The tool adds the date, the platform and the model name to its instructions, so its answers can differ from those of the API.
- A login that expires while a call is ended by force may have to be made anew.
- A tool that renews its login does so by itself. That is a request to the vendor, not to a model, and it is not counted.
