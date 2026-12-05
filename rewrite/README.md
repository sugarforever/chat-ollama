# ChatOllama web application: SvelteKit + pi durable

A standalone, single-administrator chatbot with durable agent conversations,
document knowledge bases, and MCP tools. SvelteKit serves both the browser UI
and the application HTTP/SSE API; pi durable owns agent execution. The legacy
Nuxt app does not call this backend and is not needed to run it.

## Storage compatibility

This app uses a new SQLite schema for settings, knowledge
metadata and embeddings, plus separate pi durable SQLite files and local
uploads. It cannot directly read the legacy Prisma/PostgreSQL records, older
SQLite databases, Chroma/Milvus indexes, or uploaded-file layout. Chat history,
accounts, settings and knowledge bases are not shared. No migration or
export/import tool is included; existing data is left untouched. Knowledge
content imported in a future migration would generally need reindexing.

The legacy app and this replacement can run independently on different ports.
For Compose, change both `PORT` and `ORIGIN` when using a port other than 3000.
The replacement does not need PostgreSQL, Redis, Chroma, or Milvus.

## Local Node.js setup

Run from this directory with Node **24.22.2 LTS** and pnpm **10.8.1**:

```sh
pnpm install
pnpm build
# Replace the example model ID; use your provider's URL/key.
export ORIGIN='http://localhost:3000'
export CHAT_BASE_URL='http://127.0.0.1:11434/v1'
export CHAT_MODEL_ID='your-chat-model'
# Set CHAT_API_KEY if your provider requires it.
pnpm start
```

Open the exact `ORIGIN` URL to open the workspace directly. Configure the independent embedding
endpoint and model in Settings before indexing knowledge documents. Environment
variables must be exported; `pnpm start` does not load `.env` automatically.
The `.env.example` provider URLs target Docker-to-host access; for direct local
Node execution, use addresses reachable from the host process.

For the single-service container setup, see
[Docker deployment and operations](#docker-deployment-and-operations).

This folder has its own workspace boundary and lockfile; do not install the legacy Nuxt app to run it. `server.mjs` awaits runtime bootstrap before accepting HTTP, reopens every catalogued conversation SQLite file, and closes sessions on SIGTERM/SIGINT. One process must own the data directory. Set DATA_DIR (default `data`), CHAT_BASE_URL (default `http://127.0.0.1:11434/v1`), CHAT_API_KEY, CHAT_MODEL_ID, PORT and HOST. The endpoint uses OpenAI chat completions; it is not an Ollama-specific integration.

Pinned runtime: `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, and `@earendil-works/chord` **1.5.2**. Upstream requires Node >=22.19.0; Node 24 is the selected supported LTS line. SvelteKit 2.49.1, Svelte 5.45.6, adapter-node 5.5.7, Vite 7.2.2, TypeScript 5.9.3, and Vitest 4.0.13 are pinned. See pnpm-lock.yaml for transitive pins.

Every conversation includes pi durable's native `read`, `write`, `edit`, and
`bash` tools via its `CodingTools` extension. **New conversation** uses its own
persistent directory at `DATA_DIR/sessions/workspaces/<conversation-id>`.
Existing conversations without a selected folder use the same default.

**New conversation in a folder** sets the working directory for the life of
that conversation. **Browse** opens the system folder picker on desktop and a
folder browser for the ChatOllama host on the web. You can also enter an
existing absolute path. With Docker, mount the project into the container and
browse to its location there. The sidebar groups
conversations by their selected folder and lets you start another conversation
in each group. If a folder becomes unavailable, conversation history remains
readable. Restore the folder to send new messages in that conversation.
Chat history and pi durable state are stored in
`DATA_DIR/sessions/<conversation-id>.sqlite`. The
`DATA_DIR/sessions/catalogue.sqlite` database records the chosen folder.
The sidebar and chat header use a short title based on the first user message.
Existing conversations receive a title from their saved history when reopened.

The tools have the app process's filesystem, network, and process permissions
(the `node` user in Docker). Native tools retain pi durable's interruption and
replay behavior. Selected MCP tools and `search_knowledge` for selected
knowledge bases remain available alongside them.

ChatOllama supplies a compact general-purpose assistant policy through a pi durable
prompt section, separate from tool declarations and third-party skill contents.
It covers response style, evidence, tool use, clarification, and checking results
before reporting completion. The policy is maintained in
`src/lib/server/runtime/prompt.ts`; it is not an editable conversation setting.
New and reopened conversations use the installed application's policy when pi
prepares their next generation. Policy changes are recorded through pi's native
section updates; baseline versions are not pinned per conversation. Already
prepared requests keep their captured prompt state during recovery.

Skill discovery remains separate user-role context, inserted after the leading
system message so provider adapters can recognize the assistant policy. Matching
or explicitly named skills are read before actions governed by them; supporting
files resolve relative to the skill file. Global inventory and conversation
exclusions still control discovery. The policy supplies behavioral guidance,
not permission enforcement or a filesystem sandbox.

The adapter exposes application snapshots, admission, Stop, subscriptions and close. pi types stay private. A process manager caches opening promises per conversation. Browser subscription cleanup cannot cancel agent work. SQLite WAL synchronous NORMAL protects against process crashes; no host-loss or power-loss guarantee is claimed.

The release's packaged README/types are the API reference. Pi Durable 1.5.2 uses `observeCommits({advance,end})` for stored publications and `Conversation.watch()` for live progress. `Harness.resume()` starts pending work, `root.abort()` waits for idle, and `Harness.close()` preserves pending tasks. See [provider/authentication design and upgrade validation](docs/provider-auth.md). Unsafe tools interrupted mid-call produce interrupted results; only explicitly replay-safe tools rerun.

Tests use a real local HTTP model fixture, real pi SQLite storage, and separate Node processes. They verify SIGKILL recovery without resubmission, completed work staying completed, custom URL/key forwarding, concurrent independent conversations, committed watches, explicit Stop, and detached observers.


Chat HTTP commands are `POST /api/conversations` with `{providerId, modelId, knowledgeBaseIds, mcpServerIds}`, `GET /api/conversations`, `GET /api/conversations/:id`, `POST /api/conversations/:id/messages` with `{requestId, content}`, and `POST /api/conversations/:id/stop`. `PATCH /api/conversations/:id` with `{providerId, modelId}` saves a new selection and returns the updated snapshot (200). It leaves history, knowledge and MCP selections intact, and may be used during a run. The selection applies to subsequent input. Missing/invalid fields return 400/INVALID_INPUT; an unknown or deleted provider returns 409/PROVIDER_NOT_FOUND without fallback. Creation returns 201; durable message admission returns 202 with `{id}`. Repeating an identical request ID returns that original ID, conflicting content returns 409/REQUEST_CONFLICT, and distinct input while running enters pi durable’s follow-up inbox. Snapshots include `queue` with submission `id`, `content` and `mode` (`followUp` or `steer`). `POST /api/conversations/:id/messages/:submissionId/steer` atomically promotes a pending message using pi’s exported `InboxDoc`; repeated promotion is safe, while an already consumed or withdrawn message returns 409/NOT_QUEUED. Steering applies at pi’s next post-tool or final boundary and does not interrupt an in-flight request or tool. Pending follow-ups use the active run’s configuration. Admission stores a request/content fingerprint in a native pi conversation document in the same transaction as the submission, so retries remain idempotent after Stop withdraws an unplaced message. Failed runs retain pending inputs; the UI shows the failure and paused queue, allows clearing it with native Stop, and resumes it when another message is sent. Steering a retained queue while idle returns 409/NOT_RUNNING. Stop withdraws queued input and waits for pi to reach idle; connected state observers can see cancelling while that happens.

Each turn presents a Codex-style expandable activity history above its final
answer. The history contains command groups with a persistent row for every
call in request order. Rows preview the actual command or file operation;
expanding a row opens a shell-style panel with the full input, output, and
error status. Collapsing a turn or group keeps collecting calls, and expanding
it reveals the full loaded history. Open rows retain their state as new calls
arrive. Existing saved requests supply commands after reload; older results
whose requests are outside the loaded history window may have no input panel.

`GET /api/conversations/:id/events` sends application-owned `snapshot` envelopes as SSE `data:`. Every connection receives the current full state, including when Last-Event-ID is supplied. Slow clients retain only the newest pending snapshot. Revisions are process-local and are not resume cursors. The browser discards HTTP snapshot reads overtaken by SSE updates for the same selection, without comparing revisions across application restarts. The projection includes the saved `selection: {providerId, modelId}` (also published on selection changes), committed transcript, committed assistant partial text, tool inputs/output/status/errors/uncertainty, and persisted run outcomes; it omits provider error details.

`DATA_DIR/sessions/catalogue.sqlite` stores conversation config and creation intent; each generated conversation ID has its own pi SQLite file alongside it. Startup completes interrupted creation before accepting HTTP. Unknown HTTP IDs never create session files. pi owns the single durable request receipt and user entry; the application has no second admission ledger or event journal. Same-origin mutation checks apply centrally.


The application opens directly without a login or admin password. Anyone with network access can use chat, settings, knowledge and MCP tools; bind to localhost for local use or restrict access at your reverse proxy. Set adapter-node `ORIGIN` to the exact public origin: `http://localhost:3000` for direct local HTTP, or `https://chat.example.com` behind TLS. Trust forwarding headers only from your own proxy. Every mutation requires a matching Origin header. Provider account authentication remains available for connecting AI services.

`GET /api/settings` returns named providers, default selection, the official pi-ai chat catalog/auth modes, custom protocols and independent embedding settings. Stored keys, credential environment and OAuth tokens are omitted. `POST /api/settings` accepts the complete `providers` array and/or `defaultProviderId`; omit secrets to preserve them and use an empty key to clear it. Native providers include `service`, `authMode`, `modelId` and an optional base URL/provider credential environment. Service or auth-mode changes do not inherit credentials. Stable provider IDs remain unchanged when renamed. The legacy `chat` alias edits a legacy default only. See [native setup, official account login, cloud credentials and protocol details](docs/provider-auth.md).

URLs must use HTTP(S) without embedded credentials, query strings, or fragments; local endpoints are allowed. `CHAT_*` seeds a named **Legacy chat** provider (`legacy`) once on first startup/settings read, importing previously saved `chat` settings in preference to environment values. Later environment changes do not overwrite imported providers. `EMBEDDING_*` still seeds embeddings until saved. Startup upgrades catalogue records without a provider ID to `legacy`, preserving their model, knowledge and MCP selections. Older creation clients that omit `providerId` use the default **at creation** and persist it. Changing defaults never redirects existing conversations. If the legacy provider is later removed, upgraded conversations must explicitly select another provider.

Model capabilities are managed by the system: native models use Pi’s catalog, and custom model capacities can be supplied in `DATA_DIR/model-capabilities.json`. Users do not need to configure token limits. See [model capabilities and configuration](docs/model-limits.md).

Settings persist in `DATA_DIR/app.sqlite` (0600), inside the data directory (0700). Back up the entire directory before upgrading, including SQLite WALs and private per-conversation sidecars; these contain credentials. This is an automatic additive upgrade of the rewrite's existing data, not an import of the Nuxt data format. Retain a pre-upgrade backup for rollback.

In Settings, add named providers and click **Save provider**; blank key fields preserve credentials and the removal checkbox clears them. The chat creation form selects a provider and model. Within an existing conversation open **Change model**, then use **Apply to next message** to save a different pair. Built-in model IDs come from pi-ai; custom model IDs must exist at that endpoint; upstream model rejection is shown as a failed run without provider error details. Removing a provider keeps existing history accessible but blocks new input with `PROVIDER_NOT_FOUND` until the selection is repaired. Duplicate admitted request IDs still return their original receipt after a switch or deletion.

Each new admission resolves its conversation's saved provider and model and atomically replaces `sessions/:id.endpoint.json` (0600) before configuring Pi. Active runs retain that captured endpoint/key/model across selection/default/provider edits or deletion and process restart. Recovery reads the private snapshot before resuming Pi; it does not resolve the current selection until new input. The snapshot reflects the last captured run and may contain an older key after a provider edit/removal; protect the whole data directory. Selection changes publish public snapshot events, without changing the running Pi agent. The manager's `selectModel` command and application-owned `ProviderSelection`/snapshot contracts are shared client boundaries for the Web UI and a future HTTP CLI; there is no additional execution runtime or integration with the old CLI.

Embeddings have independent configuration and require explicit collection reindexing after changes. Work continues after closing the browser; Stop explicitly cancels. Uncertain external actions require acknowledgment after checking the external system.

MCP servers are configured with `PUT /api/mcp`, using
`{"servers":[{"id":"local","transport":"stdio","command":"node","args":["server.js"],"env":{"TOKEN":"..."}}]}`
or `{"servers":[{"id":"remote","transport":"http","url":"https://host/mcp","headers":{"Authorization":"Bearer ..."}}]}`.
This replaces the entire server list, including credentials. `GET /api/mcp` returns
public configuration and credential presence flags; environment values and headers
remain server-side. Use environment/header fields for secrets. HTTP supports
Streamable HTTP; interactive OAuth setup is outside v1. Select server IDs when
creating a conversation. Only selected tools are registered, without per-call approval.

An interrupted MCP action may already have changed an external system. Snapshots
include `mcpUncertainty` and status `interrupted`; inspect the external outcome,
then explicitly `POST /api/conversations/:id/acknowledge` to allow subsequent input.
Acknowledgement does not retry the old action. Automatic model requests and all
MCP dispatch remain blocked until acknowledgement; native pi interrupted results
remain in the transcript. Running requests receive Stop's cancellation signal, but
cancellation cannot undo an external effect.

The application persists selected MCP configuration and discovery per conversation
with private file permissions, preserving a run's effective tools across restart.
Later input refreshes global configuration. The additional `.mcp.sqlite` file owns
only the application's uncertainty barrier; pi's SQLite schema is untouched. A crash
in the gap between native result commit and barrier cleanup conservatively requires
acknowledgement. This covers process failure, not host loss or power failure.

Knowledge collections and ingestion use `DATA_DIR/app.sqlite` plus generated
0600 files in `DATA_DIR/uploads`; they never modify pi's schema. Configure
`EMBEDDING_BASE_URL`, `EMBEDDING_MODEL_ID`, `EMBEDDING_API_KEY` or the independent
embedding settings. Changes to endpoint/model/key require explicit reindexing of
existing collections. A collection reindex stages a replacement generation and
publishes it atomically; incompatible collections cannot be searched or appended
to until reindex succeeds. Failed ordinary uploads affect only their own document. A failed replacement keeps compatible published passages searchable and exposes the rebuild error alongside ready status; incompatible settings still require successful reindexing.
Queued/indexing work resumes after process restart. No OCR is provided.

Authenticated knowledge HTTP endpoints:

- `GET /api/knowledge-bases`, `POST /api/knowledge-bases` with `{name}`, and
  `DELETE /api/knowledge-bases/:id`.
- `GET /api/knowledge-bases/:id/documents`; `POST` to the same URL with one
  multipart `file` field (`.pdf`, `.md`, `.markdown`, `.txt`). Upload returns 202
  with a generated document ID. Max file size 10 MiB; UTF-8 text; at most 1000 PDF
  pages and 2 million extracted characters. Text-free PDFs fail with a no-OCR
  message. Extracted chunks have at most 1200 characters and 150-character overlap.
- `GET /api/documents/:id`, `DELETE /api/documents/:id`, and
  `POST /api/documents/:id/retry`. Status is queued/indexing/ready/failed, with a
  sanitized failure message. Poll document/list APIs while indexing.
- `POST /api/knowledge-bases/:id/reindex` explicitly queues a collection rebuild.
- `POST /api/knowledge-bases/:id/search` with `{query, limit?}` returns excerpts,
  document/title, optional PDF page, cosine score and stable `sourceId`.
  `GET /api/sources/:sourceId?conversationId=:conversationId` returns inert JSON source details only when the source belongs to a selected conversation collection. The direct `/sources/:sourceId` route has the same required conversation scope. Missing scopes, unselected collections and deleted sources return 404. The UI verifies references before making them clickable and revalidates on inspection.

A conversation registers the replay-safe `search_knowledge` tool only when its
`knowledgeBaseIds` selection is nonempty. The model chooses when to search; it
cannot change the scoped collection IDs. Source IDs survive embedding reindexing
when the extracted passage is unchanged. Read-only retrieval needs no MCP outcome
barrier. Native Stop cancels a pending embedding request.

One in-process worker indexes persisted pending documents, batching at most 32
texts per embedding request. Upload admission caps pending documents at 100.
Search permits two concurrent scans and clamps top-k to 1–20. Float32 normalized
vectors are persisted in SQLite; a worker thread scans one row at a time and keeps
only top-k, avoiding a vector copy into the request heap. No external vector
service or retrieval framework is required. `tests/retrieval-scale.spec.ts`
generates 100,000 384-dimensional chunks and records latency, process RSS and
concurrent native chat responsiveness. See `docs/build-evidence.md` for results.


## Browser interface validation

Settings at `/settings` redirects to `/settings/providers`, a list of saved connections. The built-in catalog lives at `/settings/providers/new`; its entries are templates, not connected accounts. Each saved connection has its own `/settings/providers/[id]` editor. Existing connections expose only model and API-key editing; service, authentication, endpoint and protocol are plain-text details. The catalog selection fixes service/authentication for new connections. API setup automatically tests the entered key and loads the provider’s models endpoint; the model selector remains hidden until success. Most-recent creation timestamps determine the initial default, with response order as the fallback when dates are absent. Discovered model IDs persist for chat selection and execution. Interface icons use Lucide; provider brands keep their own logos. **Chat defaults** at `/settings/chat` independently selects the provider for new conversations. Embeddings, Knowledge and MCP servers also have individual routes. Links support browser Back/Forward, refresh, bookmarks and new tabs. Unsaved changes require a discard decision before leaving; drafts have stable non-secret URLs and are only persisted by Save or Connect. Settings and account-login controls use shadcn-svelte: Button, Input, Native Select, Checkbox, Textarea, Badge and confirmation dialogs. Review screenshots are uploaded to the PR description as GitHub attachments and stay out of source control. Settings also manage an independent embedding endpoint. Blank API key fields preserve saved credentials; a separate checkbox explicitly removes them. Knowledge collections support uploads, statuses, retries, deletion and explicit reindexing. A failed compatible rebuild displays its warning separately while published content remains ready.

The MCP editor replaces the complete global server list. It starts with a blank replacement and requires explicit acknowledgment: saved secrets are never fetched or filled into the editor. Supply every intended server and its full credentials; redacted presence flags are rejected. Select knowledge collections and MCP servers when creating a conversation.

The browser suite uses Chromium and a real adapter-node production build with local HTTP model/embedding and real stdio MCP fixtures. It needs no external credentials:

```sh
pnpm exec playwright install chromium
pnpm test
pnpm check
pnpm build
pnpm exec playwright test tests/acceptance.spec.ts
```

Run these serially because HTTP tests rebuild shared `build/` output. Browser tests are excluded from Vitest. Screenshots are written under ignored `test-results/` for desktop and 390-pixel layouts.

## Docker deployment and operations

This directory is a standalone replacement. It does not require or alter the legacy PostgreSQL, Redis, Chroma or Milvus services. Old-data migration is deferred. Use one app process and one replica per data directory; do not cluster Node workers or share the volume between running instances.

```sh
cd rewrite
cp .env.example .env
# Edit .env: choose exact ORIGIN, and provider/model settings.
docker compose config
docker compose up --build -d
docker compose logs -f app
```

Open the exact `ORIGIN` URL to use the workspace directly. Keep provider/MCP credentials private. Saved settings override environment defaults. For local Node execution, export the variables before `pnpm start`; Node does not automatically load `.env` here. `DATA_DIR` defaults to `./data` locally; Compose fixes it to `/data` in the persistent `rewrite-data` named volume.

The image uses Node 24.22.2 and runs `node server.mjs` as the unprivileged `node` user. It includes production JavaScript dependencies, generated adapter output and the bootstrap bundle. Stdio MCP executables and any runtimes they need must be installed by the operator in a derived image; a configured command executes inside the container, not on the host. Install them as root while building the derived image and switch back to `USER node`. Avoid credentials in image layers. HTTP MCP needs no local executable. Both transports are tested with local protocol fixtures; live third-party interoperability remains provider-specific.

Inside Docker, `localhost` means the app container. The example uses `host.docker.internal` (including a Linux host-gateway mapping). The host's model/embedding service must listen on a reachable interface and allow Docker traffic. Alternatively use a reachable LAN/service URL. Chat and embedding URLs are independent OpenAI-compatible endpoints. Select actual installed model IDs in Settings. Changing embedding settings requires **Reindex collection** for each existing collection; it never silently rebuilds your corpus.

For public access, put TLS in front of the app and set `ORIGIN=https://your-host` exactly, including any nondefault port. Only trust headers supplied by your own proxy. Disable response buffering and compression buffering for `/api/conversations/*/events`; for nginx use `proxy_buffering off`, `proxy_cache off`, and a suitably long `proxy_read_timeout`. Browser disconnects and proxy reconnects do not stop admitted work. The next SSE connection obtains a complete committed snapshot.

```sh
# Graceful shutdown preserves pending work; starting resumes it.
docker compose stop app
docker compose start app
# Destructive process-crash drill, on disposable test data only:
docker compose kill -s SIGKILL app
docker compose up -d app
```

Stop in the UI deliberately cancels a run; closing a tab does not. A crashed model request may execute again to recover unfinished work. An interrupted unsafe MCP action is different: it may already have affected the external system, so automatic model/MCP dispatch stays blocked. Inspect that system, then use **I checked the outcome — acknowledge**. Acknowledgment allows new input; it does not repeat the action. Do not infer that cancellation undoes external changes. The guarantee is recovery after application-process failure on an intact local volume, not host loss, filesystem loss or power failure.

The entire data directory is one backup unit:

```text
/data/app.sqlite                     settings, knowledge metadata/vectors
/data/uploads/                       original uploaded files
/data/sessions/catalogue.sqlite      conversation catalogue and creation intent
/data/sessions/<id>.sqlite            pi durable conversation storage
/data/sessions/                       endpoint/MCP snapshots and uncertainty sidecars
```

Preserve all files, including SQLite `-wal`/`-shm` files and per-conversation sidecars; endpoint/MCP snapshots contain secrets. Back up only while the app is stopped. For example, from this directory with the default named volume:

```sh
docker compose stop app
docker compose run --rm --no-deps --user root --entrypoint tar app -C /data -czf - . > rewrite-backup.tar.gz
docker compose start app
# Restore into an empty volume while every app instance is stopped:
docker compose stop app
cat rewrite-backup.tar.gz | docker compose run --rm -T --no-deps --user root --entrypoint sh app -c 'tar -xzf - -C /data && chown -R node:node /data'
docker compose start app
```

Protect the archive as credentials and user content. Restore into an empty volume to avoid mixing two catalogues; retain the original volume until restoration is verified. Never use `docker compose down -v` on valuable data. For a host bind mount, create its directory with ownership writable by container UID/GID 1000 and retain private permissions.

Acceptance now runs `tests/acceptance.spec.ts` against the shipped `server.mjs`, not the custom HTTP harness. Run `pnpm test`, `pnpm check`, `pnpm build`, then `pnpm exec playwright test` **serially**. It covers workspace/settings, named-provider creation and in-conversation switching, uploads/cited retrieval, MCP, Stop, offline/reconnect, SIGKILL chat recovery, actual interrupted indexing recovery, and unsafe MCP no-repeat across two restarts. Fixtures need no external keys. See [build evidence](./docs/build-evidence.md) and the [rewrite validation workflow](../.github/workflows/rewrite.yml) for verification details; the existence of packaging files alone does not establish a successful container smoke test.

On a disposable Docker host, `sh tests/container-smoke.sh` builds the image in a unique temporary Compose project, verifies direct access and a saved collection after SIGKILL/restart, and removes only that project's volume. It needs port 3000 free. This smoke is separate from the comprehensive host-built protocol/browser acceptance; its local execution was blocked by Docker availability. Ubuntu CI verified Compose configuration, image construction, and this container restart smoke on commit `ce0fa64`: [validation run](https://github.com/sugarforever/chat-ollama/actions/runs/41158776362). The local Docker limitation does not describe that successful remote run.


### Workspace interface

The rewrite uses one neutral workspace style across chat, settings and error recovery pages. Chat keeps model selection in a compact **Change model** editor, with keyboard focus returned after applying or pressing Escape. On mobile the transcript scrolls independently while the composer remains visible. Provider logos are served locally. New-conversation setup, tool activity and source excerpts use the same controls and surfaces as Settings.

### Agent Skills

Skills are installed into one global inventory. In a conversation, open **Skills**
in the header to view the inventory and turn individual skills off or on. All
global skills are available by default, including newly installed skills.
Exclusions are saved only for that conversation and survive restarts. Changes
can be made once the response and queued messages finish, and apply to the next
message. Active runs retain their captured discovery context.
Excluding a skill does not delete it, erase prior messages, or restrict native
filesystem tools from reading files. Use **Manage global skills** to install or
remove skills for the whole instance.

Open **Settings → Skills** to install reusable Agent Skills. **Select folder**
opens your computer's directory picker and uploads the selected folder's files,
including references, scripts and assets. A folder may contain one skill or many
nested skills. ChatOllama finds each `SKILL.md` and lets you select which skills to
install; supporting files belong to their nearest skill folder.

You can also paste a public HTTPS GitHub repository URL or a
`https://github.com/owner/repo/tree/ref/folder` URL. Branches containing slashes
are supported (the longest matching ref wins); imports record the resolved
commit URL. Private repositories and other Git hosts are not supported yet.
The **Popular skills** catalog includes document skills, frontend design and
skill creation from [Anthropic](https://github.com/anthropics/skills), plus React
and web design guidance from [Vercel](https://github.com/vercel-labs/agent-skills).
Each catalog entry links to its source and installs with one click.

Every skill needs YAML frontmatter with a lowercase, hyphenated `name` (up to
64 characters) and a nonempty `description`. Import limits are 100 skills,
1,000 files, 20 MiB total, 5 MiB per file and 128 KiB per `SKILL.md`. Previewed
imports expire after 30 minutes; at most 10 previews may be pending. Duplicate
names fail without replacing existing skills; remove a skill before installing
a replacement. Repository symlinks and submodules are rejected. Importing does
not execute scripts or install system dependencies. Some third-party skills
require additional runtimes, packages, API keys or external services.

Installed skill names, descriptions and file locations are available to all
conversations on their next message, including existing conversations. The
agent reads matching instructions with its native file tools on demand. Active
runs retain their discovery context; later messages refresh it. Removal stops
advertising a skill, while previous transcript content remains in history.
Third-party skill instructions and scripts have the same filesystem/process
access as other native agent tools when used; install sources you trust.

Skills and staged uploads live under `DATA_DIR/skills/`, which must be included
in backups alongside the rest of `DATA_DIR`. Conversation skill-context
snapshots live in `DATA_DIR/sessions/*.skills.json`. The Node server defaults
`BODY_SIZE_LIMIT` to 22 MiB for multipart skill uploads; if you override it or
use a reverse proxy, allow at least 22 MiB to use the full import limit.

Skill storage follows the application's single-process deployment requirement.
Each skill directory is published atomically. A process crash during a multi-skill
installation can leave a subset installed; refresh the installed list before
retrying the remaining skills.

## Desktop application (macOS)

The Electron shell reuses this application and bundles its Node 24 backend.
See [desktop development, data ownership, packaging and release instructions](docs/desktop.md).

## Automatic context compaction

Automatic/background compaction uses Pi Durable's native summary tasks and valid
history cut points. Each conversation stores a policy derived from its captured
effective model limits. There is no new settings field or storage migration.
Existing idle conversations receive the policy when reopened or next admitted;
active recovered runs keep their stored policy and captured endpoint until they
finish.

The policy reserves the model's full output allowance twice (one answer and one
summary), a conservative estimate
of assistant instructions, skill discovery and all installed tool schemas, plus
15% of the remaining window (at least 256 tokens) for summary growth, framing and
estimation uncertainty. Of the space left, 25% is retained as recent verbatim
history and 20% is the distance between background and blocking thresholds.
The estimate charges ASCII at three characters per token and non-ASCII at up to
one token per UTF-8 byte. These are safety estimates, not a provider tokenizer or
a guarantee that every request fits. Pi uses reported usage when available and
its native history estimator otherwise.

Idle admission refreshes tools, endpoint and skills before deriving the policy.
A background summary from the preceding run finishes before its captured provider
is replaced. Queued or steered input keeps the active run's policy. A configuration
that cannot leave 512 tokens of usable context fails admission with
`CONTEXT_BUDGET`; existing history remains readable. Reduce fixed prompt/skill/tool
overhead or choose a larger context window. A single oversized input or a history
with no valid native cut point cannot be repaired by summarizing an older prefix;
Pi retains its normal provider-error/overflow behavior in that case.

`tests/automatic-compaction.spec.ts` uses deterministic local responses and real
SQLite storage across Node processes. It records elapsed time, summary-inclusive
reported tokens and completed external actions. These fixtures validate lifecycle
and accounting, not summary quality or real-model recall.

## Goal workbench

Open **Goals** from the chat sidebar or `/goals`. Describe the result in natural
language, select a provider/model, and explicitly allow ongoing supplied-text
analysis and Markdown work. That standing permission is reusable until revoked;
ordinary answers cannot grant it. Review the interpreted result agreement and
correct it with **Edit agreement** when needed.

The first executable capability slice analyzes the text you provide and saves
Markdown results. It can prepare a real document without a URL, review progress
without external changes, verify the saved content in a separate model conversation,
and distinguish each weekly delivery from the continuing Goal. Missing live data,
web access, shell, MCP actions or external publication capabilities lead to a concrete
question; Goal creation does not inherit chat's unrestricted CodingTools. Independent
Goals continue when another Goal is waiting. A once Goal can also contain up to
five independent text deliverables: ready items advance serially while individual
items wait for input. Each item retains its own criteria, artifact, evidence and
clarifications. Reply in that item's card; an untargeted reply is inferred only
from the current question or a single waiting item, and ambiguous replies return
409. Already accepted items are never regenerated by another item's answer.

After every item succeeds, the runtime saves a combined Markdown artifact and
independently verifies the overall agreement, including cross-document requirements.
The Goal completes only after that verification succeeds. Overall acceptance replies
are separate context for another strict verification; they cannot force acceptance
or rewrite accepted items. **Edit agreement** starts a revised work agreement and
retains historical artifacts, but does not carry acceptance over to changed criteria.
Timed waits and unanswered questions retain durable review wakes; **Review now**
reconsiders waiting items. A general dependency graph and scoped MCP/knowledge
capabilities remain outside this text-work slice.

Weekly agreements need a resolved IANA timezone, weekdays and local preparation/
delivery times. The next admitted window retains its identity across restart;
Dublin DST is covered by tests. A DST change that leaves no preparation/delivery
window asks for corrected times. A late existing period resumes through Pi Durable;
there is no application skip/backfill policy. Stopping the host stops execution until
restart. Closing the browser does not stop the Goal.

Defaults are engineering limits: two simultaneous Goal model phases globally,
60 provider requests per UTC day globally, 12 per Goal (adjustable), a 90-second
phase deadline, four actual requests per phase including recovery, and at most
two content revisions per item after failed acceptance. Every provider-body dispatch reserves
budget durably; provider-internal retries are disabled. Unknown request outcomes
remain charged. **Change provider or limits** can change the saved selection,
priority, daily budget and explicit hard stop. Expected delivery time is separate
from the hard stop. Pause and revoke persist a generation fence before cancelling
old work; Resume does not reinstate revoked authorization.

**Saved results** displays/downloads Markdown; saving alone does not mean acceptance.
Host checks require a saved artifact plus quoted evidence for every agreement criterion
from independent verification. These checks do not prove real-world factual correctness
or subjective quality. Evidence gaps ask for a decision; there is no manual-success
button that bypasses acceptance. **Activity and retrospect** preserves routine work,
verification and evidence-based strategy changes without push messages. The workbench
shows the latest 50 activity/period/artifact records; older documents are retained and
an artifact's stable API URL remains readable. External notifications, question expiry
and general resource-event subscriptions are not implemented in this first slice.

HTTP endpoints use the existing single-administrator network-access model and
same-origin mutation checks:

- `GET/POST /api/goals`: list/create; creation returns a committed Goal ID (201),
  not a promise that background work is already complete.
- `GET /api/goals/:id`: current agreement, status, periods, artifacts and activity.
- `POST /api/goals/:id/commands`: `{requestId, expectedRevision, action}` for
  pause/resume/cancel/review/authorize/revoke; answer/edit also require `text`.
  `configure` accepts explicit provider/model selection, priority, dailyRequests
  or nullable deadlineAt. Repeated identical IDs return the original receipt;
  conflicting content or stale revisions return 409.
- `GET /api/goals/:id/artifacts/:artifactId`: scoped artifact JSON; `?download=1`
  downloads inert Markdown.

`DATA_DIR/goals.sqlite` owns Goal documents, command receipts, budgets, native model
conversations and loop checkpoints. Include it and its WALs in the existing stopped
whole-directory backup. This is additive storage; no legacy monitor or chat migration
is performed. Keep the matching task definitions available while pending Goals exist.

`tests/goals-runtime.spec.ts`, `goals-recovery.spec.ts`, `goals-http.spec.ts` and
`goals.acceptance.ts` exercise real SQLite and local protocol fixtures, including
separate-process SIGKILL during generation and verification. These are execution and
state guarantees on an intact volume, not real-model quality, live sports forecasts,
power-loss recovery or external side-effect exactly-once guarantees.
