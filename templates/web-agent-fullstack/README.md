# {{ project_name }}

A web chat with an AI agent on AWS, generated from the ARKHO `web-agent-fullstack`
template. Signed-in users (Cognito) talk to the agent directly from the browser,
with text, images, files and voice notes, and can get voice answers. There is no
WhatsApp, no phone number and no person taking over a conversation: what the
user writes goes to the agent and the agent's answer comes back live.

- **Roles and permissions:** hidden `developer` and `admin`
  (more roles are created from the web, as a copy of another); a user with no
  role has no access until an admin assigns one; what each role sees and does lives in
  DynamoDB and changes without a deploy. See [docs/ACCESS.md](docs/ACCESS.md).
- **Agente IA** (Configuración, developers only): instructions, messages, model,
  inference parameters and variables of the agent, kept in Amazon Bedrock Prompt
  Management with drafts, versions with author and rollback, editable from the
  AWS console too. See [docs/PROMPT_MANAGER.md](docs/PROMPT_MANAGER.md).
- **The chat API** the frontend uses (routes, types, realtime events):
  [docs/CHAT_API.md](docs/CHAT_API.md).
- First steps: put your email in `DEVELOPER_EMAILS` (backend/.env), sign in once,
  deploy, then open Configuración > Agente IA.

| Folder | What it is | Based on |
|---|---|---|
| `backend/` | CDK stack: Cognito, REST API, the chat module (`lib/stack/chat`) and the AI agent (`lib/stack/agent`, code in `backend/src/agent`) | `aws-cdk-serverless-backend` |
| `frontend/` | React SPA with the chat (`src/features/chat`) | `frontend-base` |

A project generated with `components=backend` or `components=frontend` only has
that folder; everything below about the other one does not apply.

## How it works

```
Frontend -> REST API (Cognito) -> send-message: stores the message (DynamoDB), checks the
                                  agent is on and the user's hourly limit, queues one job
                                  (agent-jobs FIFO SQS), answers 202
agent-worker (SQS) -> reads voice notes (Transcribe) and images/files (Bedrock vision),
                      invokes the agent (AgentCore Runtime or Lambda, `channel: web`),
                      stores the answer (and its voice version, Polly) and publishes it
Frontend <- AppSync subscription, one channel per user (`chat-<Cognito sub>`)
```

- Each chat belongs to one Cognito user: the REST API takes the user from the
  token only (`sub`), never from the body, and the realtime authorizer plus a
  subscription resolver let a user listen to their own channel only.
- A chat is identified by a UUID the browser makes when it starts one; its
  first message creates the conversation. The title is the first message.
- Files go from the browser straight to a private S3 bucket with a presigned
  URL (`POST /chat/uploads`), and the message names the file's key; the web
  only gets short-lived presigned URLs to show them.
- A failed turn (the agent crashed or timed out) marks the user's message
  `failed` and sends a `message_failed` event with a safe text; the user can
  send it again. Nothing technical reaches the user.
- The agent never answers while it is switched off (`"enabled": false` in its
  prompt parameter, or the prompt manager's switch): sending answers
  `409 AGENT_DISABLED`.

## Run it locally (no AWS)

```bash
# Backend: tests and synth only, nothing is deployed
cd backend                      # .env was written with your answers (gitignored)
npm install
npm test                        # vitest: CDK assertions
python -m unittest discover -s test/python -v   # Lambda unit tests (chat API, agent-worker...)
npx cdk synth --quiet

# Frontend: with VITE_AUTH_PROVIDER=mock the chat runs on demo data
cd ../frontend
{{ package_manager }} install
{{ package_manager }} run dev   # http://localhost:5173/chat, any credentials
```

In demo mode a demo agent answers a couple of seconds after you write, through
the same realtime path AppSync uses, so the whole screen can be exercised.

## Sign-in and brand

| Setting | Where | Notes |
|---|---|---|
| Brand colours and logo | `frontend/src/styles/brand.json` | `primary` and `secondary` hex (empty secondary = a dark shade of the primary), `logo` and `logoOnDark` paths under `frontend/public/`. Tailwind turns each hex into a full palette at build time; `dev` picks up an edit by itself. |
| Sign-in layout | `frontend/src/features/auth/layouts/` | One of `basic`, `brand-panel`, `insights`, `orbit`, chosen at generation; `index.ts` re-exports it. |
| Verification code | `frontend/.env` `VITE_MOCK_AUTH_OTP`, `backend/.env` `EMAIL_MFA_ENABLED` + `SES_FROM_EMAIL` | Mock mode: code `000000`. Real: Cognito email MFA through SES (verified sender, SES out of the sandbox). |
| Microsoft / Google buttons | `backend/.env` `SSO_PROVIDERS`, `frontend/.env` `VITE_AUTH_SSO_PROVIDERS` | Shown in mock too, as a preview; a click there explains what is still missing instead of signing in. See [Sign in with Microsoft or Google](#sign-in-with-microsoft-or-google). |

## Deploy and connect the frontend

1. **Deploy the backend**

   With `AGENT_RUNTIME=agentcore` (the default), AgentCore Runtime delivers its
   X-Ray traces through CloudWatch Logs, which a fresh account/region has not
   enabled yet - do it once, before the first deploy, or `cdk deploy` fails on
   `AgentFactory/Runtime/Runtime/TracesDelivery` ("X-Ray Delivery Destination
   is supported with CloudWatch Logs..."). X-Ray also needs a resource policy
   to write to the log groups it uses (`AccessDeniedException ... PutLogEvents
   on the aws/spans Log Group` otherwise):

   ```bash
   aws logs put-resource-policy --policy-name TransactionSearchXRayAccess --policy-document '{
     "Version": "2012-10-17",
     "Statement": [{
       "Sid": "TransactionSearchXRayAccess",
       "Effect": "Allow",
       "Principal": { "Service": "xray.amazonaws.com" },
       "Action": "logs:PutLogEvents",
       "Resource": [
         "arn:aws:logs:<your-region>:<your-account-id>:log-group:aws/spans:*",
         "arn:aws:logs:<your-region>:<your-account-id>:log-group:/aws/application-signals/data:*"
       ],
       "Condition": {
         "ArnLike": { "aws:SourceArn": "arn:aws:xray:<your-region>:<your-account-id>:*" },
         "StringEquals": { "aws:SourceAccount": "<your-account-id>" }
       }
     }]
   }' --profile <your-profile> --region <your-region>

   aws xray update-trace-segment-destination --destination CloudWatchLogs --profile <your-profile> --region <your-region>
   # Takes a couple of minutes to go from PENDING to ACTIVE
   # (aws xray get-trace-segment-destination --profile <your-profile> --region <your-region>).
   ```

   ```bash
   cd backend
   # .env: check AWS_REGION (a region where Bedrock and your model are available).
   # The account comes from the AWS profile you deploy with (SSO): no keys, no account id.
   aws sso login --profile <your-profile>
   npx cdk bootstrap --profile <your-profile>   # once per account/region
   npx cdk deploy --profile <your-profile>
   ```

   Note the outputs: `ChatEventsGraphqlUrl` (the realtime URL), `ChatMediaBucketName`,
   the REST API URL, and the Cognito user pool and client ids.

2. **Point the frontend at it** - in `frontend/.env`:

   ```
   VITE_AUTH_PROVIDER=cognito
   VITE_COGNITO_USER_POOL_ID=<UserPoolId>
   VITE_COGNITO_USER_POOL_CLIENT_ID=<UserPoolClientId>
   VITE_API_BASE_URL=<RestApiUrl>
   VITE_APPSYNC_URL=<ChatEventsGraphqlUrl>
   ```

   Create the first administrator (sign-up is closed: admins create the
   rest from the Usuarios screen, if you included it):

   ```bash
   POOL=<UserPoolId>; EMAIL=you@example.com
   aws cognito-idp admin-create-user --user-pool-id $POOL --username $EMAIL      --user-attributes Name=email,Value=$EMAIL Name=email_verified,Value=true
   aws cognito-idp admin-add-user-to-group --user-pool-id $POOL --username $EMAIL --group-name admin
   ```

   Cognito emails a temporary password; sign in, set yours, and open **Chat**.
   (Without user management, create the `admin` group first:
   `aws cognito-idp create-group --user-pool-id $POOL --group-name admin`.)

3. **Try it** - open **Chat**, write to the agent and wait for its answer: it comes
   live through the realtime channel. Voice notes and voice answers need
   `VOICE_PROVIDER=polly`; images and files need `AGENT_VISION_MODEL_ID`
   (see [Voice](#voice) and [Chat configuration](#chat-configuration)).

## Deploying the frontend on Amplify

`frontend/amplify.yml` is the build. Connect the GitHub repository from the
Amplify console, one branch per environment, and set up in the console:

1. **Environment variables** (per branch, from that environment's backend
   stack outputs and `frontend/.env.example`): `VITE_AUTH_PROVIDER=cognito`,
   `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_USER_POOL_CLIENT_ID`,
   `VITE_ADMIN_GROUP`, `VITE_AUTH_SSO_PROVIDERS`, `VITE_COGNITO_DOMAIN`,
   `VITE_AUTH_REDIRECT_SIGN_IN`, `VITE_AUTH_REDIRECT_SIGN_OUT`,
   `VITE_API_BASE_URL`, `VITE_USERS_API_PATH`, `VITE_APPSYNC_URL`. They all
   end up in the public bundle, so nothing secret goes here.
2. **Rewrites and redirects**: the app routes in the browser, so every path
   that is not a file serves `index.html`. Without it, reloading a route like
   `/chat` is a 404.

   | Source | Target | Type |
   | --- | --- | --- |
   | `</^[^.]+$\|\.(?!(css\|gif\|ico\|jpg\|js\|png\|txt\|svg\|woff\|woff2\|ttf\|map\|json\|webp)$)([^.]+$)/>` | `/index.html` | 200 (Rewrite) |

The build uses Node from `.nvmrc` (pnpm, installed fresh since there is no
pinned version yet) and caches the pnpm store between builds. No CodeArtifact
login needed - this template depends on public npm packages only.

## Sign in with Microsoft or Google

Optional buttons ("Iniciar sesión con Microsoft", "Continuar con Google") next
to email and password, through the Cognito Hosted UI. Chosen at generation
(`sso_providers`), or later: `SSO_PROVIDERS=microsoft,google` in
`backend/.env` and `VITE_AUTH_SSO_PROVIDERS=microsoft,google` in
`frontend/.env` (`VITE_AUTH_PROVIDER=cognito` only).

1. **Deploy once.** A listed provider without its ids is skipped with a
   warning, but the Hosted UI domain is created. Note two outputs:
   `CognitoIdpRedirectUri` (`https://<domain>.auth.<region>.amazoncognito.com/oauth2/idpresponse`)
   and `CognitoDomainUrl`.
2. **Microsoft (Entra ID)** - Azure portal > Microsoft Entra ID > App
   registrations > *New registration*, platform *Web*, redirect URI =
   `CognitoIdpRedirectUri`. Copy the *Application (client) ID* and the
   *Directory (tenant) ID*, then Certificates & secrets > *New client secret*.
   In `backend/.env`:

   ```
   ENTRA_ID_CLIENT_ID=<application id>
   ENTRA_ID_CLIENT_SECRET=<secret value>
   ENTRA_ID_ISSUER_URL=https://login.microsoftonline.com/<tenant-id>/v2.0
   ```

3. **Google** - Google Cloud Console > APIs & Services > *OAuth consent
   screen* (app name, support email, scopes openid, email, profile), then
   Credentials > *Create credentials* > *OAuth client ID*, type *Web
   application*, authorised redirect URI = `CognitoIdpRedirectUri`. In
   `backend/.env`: `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
4. **Redeploy** (`npx cdk deploy`): the providers are created and added to the
   app client.
5. **Frontend** - in `frontend/.env`, `VITE_COGNITO_DOMAIN=<CognitoDomainUrl>`
   (with or without `https://`). After sign-in Cognito returns to
   `VITE_AUTH_REDIRECT_SIGN_IN` (`/auth/callback`) and after sign-out to
   `VITE_AUTH_REDIRECT_SIGN_OUT` (`/login`); both must be listed in the backend
   `AUTH_CALLBACK_URLS` / `AUTH_LOGOUT_URLS` (defaults: `http://localhost:5173/...`).
   Add the production URLs there before deploying for real.

A federated user gets a Cognito account on first sign-in but **does not join
the `admin` group automatically**: an admin assigns the role from Usuarios
(or `admin-add-user-to-group`). Mapping Entra or Google groups to roles is a
later step. Client secrets come from `backend/.env` at synth time; move them to
AWS Secrets Manager before production.

## AI agent

Chosen at generation (`AGENT_RUNTIME` in `backend/.env`); the agent's code is
`backend/src/agent` (Python, Bedrock) and is the same for both runtimes.

| `AGENT_RUNTIME` | What is created | When |
|---|---|---|
| `agentcore` (default) | The agent image (ARM64, built by `cdk deploy`) on **Bedrock AgentCore Runtime**, X-Ray traces, AgentCore Memory | Managed sessions per user and chat, memory, traces; scales on its own |
| `lambda` | The same image as a container **Lambda** (ARM64, 2048 MB, 120 s), same memory | Low traffic, simplest to operate |
| `none` | Nothing: no agent resource at all | The chat deploys but sending a message answers `409 AGENT_DISABLED` |

With either runtime the stack also creates:

- `agent-prompt` Parameter Store parameter (output `AgentPromptParameterName`):
  JSON with `enabled`, `basePrompt`, `businessName`, `greeting`, `refusal` and
  `timezone`, seeded from `AGENT_BUSINESS_DESCRIPTION`.
- `agent-jobs.fifo` SQS queue (+ `agent-jobs-dlq.fifo`) and the
  `chat-agent-worker` Lambda: `send-message` queues each user message (one
  message group per chat, so a chat's turns run in order and other chats run in
  parallel) and the worker invokes the agent and stores the answer as a
  `role: agent` message. At most 10 agent turns run at once, to protect the
  account's Bedrock quotas.
- AgentCore Memory, unless `AGENT_MEMORY_MODE=off`: `conversation` (only the
  conversation, as events), `facts` (+ semantic facts and user preferences,
  namespaces `/facts/{actorId}` and `/preferences/{actorId}`),
  `facts_summaries` (+ summaries, `/summaries/{actorId}/{sessionId}`). Events
  expire after 30 days; the memory is retained when `ENV_NAME=prod`.

How it behaves:

- The agent's session is per user and chat (`web-<hash>`), the memory knows the
  user as `web-<hash>` across chats. The Cognito `sub` itself never reaches the
  agent runtime. How long a session lasts (a clean one per message, one that
  ends after N quiet minutes, or none) is set in Agente IA > Memoria y límites.
- `AGENT_RATE_LIMIT_PER_HOUR` agent replies per **user** per hour (atomic counter
  on the user's profile item, shared by all their chats); beyond it the agent
  is not called and the chat answers `429 RATE_LIMITED`.
- An off-topic (`blocked`) answer is shown as the agent wrote it. When the
  agent fails or times out, the user's message is marked `failed` and the web
  shows "El asistente no pudo responder": there is nobody to hand it to.

**Edit the prompt**: Configuración > Agente IA (developers), or Parameter Store >
`AgentPromptParameterName`. No deploy needed; the agent reads it at runtime.
CloudFormation only rewrites the parameter when its seed changes, so your edits
survive every deploy unless you change `AGENT_BUSINESS_DESCRIPTION` (or the
project name), which resets it to the new seed - copy your prompt first.

**Switch it off and on**: the switch of the Agente IA screen, or `"enabled":
false` in that parameter; within a minute `send-message` stops queuing and
answers `409 AGENT_DISABLED`. To remove every agent resource:
`AGENT_RUNTIME=none` and deploy.

**Before the first deploy**: enable the model of `AGENT_MODEL_ID` in Bedrock >
Model access (the default is the `us.` cross-region inference profile of
Claude Sonnet 4.6; IAM is scoped to exactly that model), and have Docker
running: `cdk deploy` builds the ARM64 image (on an x86 machine through
Docker's emulation, slower). `cdk synth` and the tests do not need Docker.
AgentCore traces need CloudWatch Transaction Search enabled once per account
(CloudWatch > Application Signals > Transaction Search).

**Cost**: Bedrock tokens per agent turn (the bulk of it; `MODEL_MAX_TOKENS` 1024
per reply), AgentCore Runtime per vCPU-second the agent actually works and per
GB-second of memory while its session is alive (AgentCore pricing page; an idle
session ends after its idle timeout, 15 minutes by default), AgentCore Memory per
stored event and, with `facts` / `facts_summaries`, per extracted record (the
extraction is extra model calls), or Lambda per GB-second for the `lambda`
variant. SQS, the worker and Parameter Store are cents. The rate limit and the
concurrency cap bound the worst case.

**Test it**: `npm test` (CDK, every variant) and
`python -m unittest discover -s test/python -v` (chat API and worker) run
without AWS. Deployed: write in the chat; the answer shows up as the agent's, and
the worker's log (`chat-agent-worker`) records each turn's outcome and token usage
(never the messages). Jobs that failed twice wait 14 days in
`AgentJobsDeadLetterQueueUrl`.

| Variable | Meaning |
|---|---|
| `AGENT_RUNTIME` | `agentcore`, `lambda` or `none` (unset = `none`). |
| `AGENT_MODEL_ID` | Bedrock model id or inference profile id. |
| `AGENT_BUSINESS_DESCRIPTION` | One or two sentences that seed the base prompt. |
| `AGENT_MEMORY_MODE` | `off`, `conversation`, `facts`, `facts_summaries`. |
| `AGENT_RATE_LIMIT_PER_HOUR` | Initial agent replies per user per hour (default 30; empty = no limit). Configuración > Agente IA > Memoria y límites changes it afterwards; a deploy that changes this value overwrites those edits. |
| `AGENT_BUSINESS_API_URL` | Optional HTTPS API the agent's tools may call. |
| `AGENT_VISION_MODEL_ID` | Optional Bedrock model that reads the images and documents users send (without it the chat does not offer them). |
| `AGENT_NARRATION_MODEL_ID` | Optional small model that retells an answer as natural speech before Polly reads it (needs `VOICE_PROVIDER=polly`). |
| `RAG_PROVIDER` | `none` (default), `s3vectors` or `pgvector`: the knowledge base of the agent (see [Knowledge base](#knowledge-base)). |

## Chat configuration

In `backend/.env` (gitignored).

| Variable | Meaning |
|---|---|
| `ADMIN_GROUP` | Cognito group of the admin role (default `admin`). |
| `MEDIA_RETENTION_DAYS` | Days the `chat-media` bucket keeps uploaded files and voice answers. Empty = keep forever. |
| `MEDIA_URL_TTL_SECONDS` | Lifetime of the presigned URLs the web gets for files (default 900). |
| `CHAT_MAX_AUDIO_SECONDS` | Longest voice note the chat accepts (default 120, up to 600). |
| `USAGE_TIMEZONE` | Time zone of the usage days (default `America/Santiago`). |
| `USERS_API_ENABLED` | `true` deploys the Usuarios API (`/admin/users`). |

Accepted files (what `GET /chat/voice-config` reports): images JPEG, PNG, WebP
and GIF up to 3.75 MB, documents (PDF, Word, Excel, CSV, text, Markdown, HTML)
up to 4.5 MB and voice notes (WebM, Ogg, MP4/M4A, MP3, WAV, FLAC) up to 10 MB;
a type the deployment cannot read is not offered.

Jobs the worker cannot finish after SQS's retries wait 14 days in the
`AgentJobsDeadLetterQueueUrl` queue: fix the cause, then redrive them.

## Voice

`VOICE_PROVIDER` (asked as "Voice for the agent?" at generation, and as
`VITE_VOICE_PROVIDER` in `frontend/.env`) is `none` or `polly`:

- **none** (default): nothing of this is deployed; the chat offers no voice notes and answers
  are text only.
- **polly**: the chat can record voice notes (WebM from the browser). The worker
  transcribes each one with Amazon Transcribe (batch job, up to 60 s) and the agent
  answers the text; the transcript is kept on the audio message (`text`) and the web
  shows it. The answer can also go as an audio message read by Amazon Polly (MP3),
  after the text one.

The **Configuración > Voz** screen (permission `voice`, admin by default) chooses,
without a deploy: the provider (including turning voice off again), the Polly voice
and engine with a sample to listen to, the Transcribe language (es-US or es-ES) and
when an answer also goes as audio: only to a user who wrote by voice note
(default), always, or never. They live in the `<project>-<env>-voice-settings`
parameter (a deploy that changes its seed overwrites them), served at
`/admin/voice`. Polly and Transcribe are billed per use and appear in the
Dashboard's "Uso y costos". With voice the agent worker waits for Transcribe, so
its timeout is 210 s instead of 150 s.

Amazon Nova Sonic (speech to speech) is not included: it would replace Transcribe,
the agent and Polly for voice notes and skip the prompt manager, tools and safety
rules.

## Knowledge base

`RAG_PROVIDER` (asked as "Knowledge base for the agent?" at generation, and as
`VITE_RAG_PROVIDER` in `frontend/.env`) is `none`, `s3vectors` or `pgvector`. The code ships in
every project; `none` (the default) deploys and shows nothing of it.

- **s3vectors**: an Amazon S3 Vectors bucket and index, billed per use, no database and no VPC.
- **pgvector**: your own PostgreSQL with the pgvector extension. Put the ARN of the Secrets
  Manager secret with the connection in `RAG_PGVECTOR_SECRET_ARN`; the stack never creates the
  database, a VPC or a NAT. To reach a private database, `RAG_VPC_ID`, `RAG_SUBNET_IDS` and
  `RAG_SECURITY_GROUP_IDS` join an existing VPC. See [docs/RAG_PGVECTOR.md](docs/RAG_PGVECTOR.md).

With either one the **Agente IA > Conocimiento** tab (developers; permissions `knowledge.view` and
`knowledge.manage`) is one guided view: 1 Subir (files, pasted text or question and answer pairs
into collections), 2 Revisar (a Claude model proposes the fragments of each section, the code
verifies numbers, names and size against the original, and a person approves), 3 Publicar and 4
Probar (suggested questions run against what is published). Only published fragments reach the
agent, through its `search_knowledge` tool, and the text is the document's own, never rewritten.
Before the first deploy enable Titan Text Embeddings v2 and the `RAG_STRUCTURING_MODEL_ID` model
(default Claude Haiku 5.5) in Bedrock > Model access.

The design is in [docs/RAG_DESIGN.md](docs/RAG_DESIGN.md) and the API behind the tab in
[docs/RAG_API.md](docs/RAG_API.md). `npm run dev:demo` in `frontend/` runs the tab on demo data
(pgvector shown) with no backend.

## Dashboard and usage

The **Dashboard** page (sidebar and title) is a set of tabs; the template ships
one, **Uso y costos**: agent queries by outcome (answered, off-topic, failed),
average response time, tokens, messages and the estimated USD per service
(Bedrock, AgentCore, and Polly and Transcribe once the project uses voice), per day
and against the previous period. A project adds its own tab with one entry in
`frontend/src/features/dashboard/tabs.ts`; we configure those per client.

- Every billable event is one item of the `chat-usage` table (partition = local
  day, kept 400 days): `agent-worker` records each message and each agent turn
  (outcome, tokens, duration), plus the speech and transcription it used. Writing
  is best effort: a failed write never breaks an answer.
- The costs are **estimates** from the list prices in `common/chat/usage.py`
  (`PRICES`, with the date they were checked, shown on the page); they are not the
  AWS bill. The model priced is `AGENT_MODEL_ID` of the deploy, so a model chosen
  later from the prompt manager is still priced as the deployed one.
- Days use `USAGE_TIMEZONE` (default `America/Santiago`).
- `GET /chat/usage` needs the `dashboard` page permission, which the admin role
  has by default.

## Backend API (all behind the Cognito authorizer)

The chat routes need the `chat` page permission (403 otherwise); every call acts
on the signed-in user's own chats only. Full types, errors and the realtime
events are in [docs/CHAT_API.md](docs/CHAT_API.md).

| Method | Path | Body / query | Returns `data` |
|---|---|---|---|
| GET | `/chat/conversations` | | `{ conversations: [{ id, title, lastMessage, lastMessageAt, unread }] }`, most recent first |
| GET | `/chat/conversations/{chatId}/messages` | `[?before=<iso>&limit=50]` | `{ messages, nextBefore? }`, oldest first, files with a presigned `media.url` |
| POST | `/chat/messages` | `{ chatId, text?, attachments? }` | `202 { message, messages }`; the answer arrives by realtime; 409 `AGENT_DISABLED`, 429 `RATE_LIMITED`, 422 |
| DELETE | `/chat/conversations/{chatId}` | | 204: the chat, its messages and its files |
| POST | `/chat/uploads` | `{ chatId, files: [{ filename, contentType, size }] }` | `{ uploads: [{ key, uploadUrl, contentType }] }`: presigned PUTs under the user's own prefix |
| GET | `/chat/voice-config` | | what the UI may offer: voice notes, voice answers, limits and accepted types |
| GET | `/chat/usage` | `?from=&to=` | the "Uso y costos" tab (permission `dashboard`) |
| GET, PUT | `/admin/voice` | | the voice settings (permission `voice`); `POST /admin/voice/preview` plays a sample |
| GET, PUT | `/admin/agent/settings` | | memory window and hourly limit (permission `agent.settings`) |
| ANY | `/admin/agent/knowledge/{proxy+}` | | the Conocimiento tab, with `RAG_PROVIDER` on (permissions `knowledge.view`, `knowledge.manage`; [docs/RAG_API.md](docs/RAG_API.md)) |

With `USERS_API_ENABLED=true`, the Usuarios screen's API (one `admin-users`
function over Cognito, roles = the `admin` group plus the ones made from the web):

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/admin/users` | | users with their roles |
| POST | `/admin/users` | `{ email, name?, roles? }` | the user; Cognito emails the temporary password |
| PATCH | `/admin/users/{username}` | `{ name?, email?, roles? }` | 204 |
| PATCH | `/admin/users/{username}/status` | `{ enabled }` | 204 |
| POST | `/admin/users/{username}/password` | | `{ temporaryPassword }` |
| DELETE | `/admin/users/{username}` | | 204 |

Nobody can disable, delete or change the roles of their own account. Each
successful change logs one JSON line (`"audit": "admin-users"`) with the acting
admin, the action, the target user and the roles - never a password - in the
function's CloudWatch log group; CloudTrail also records the Cognito `Admin*`
calls themselves.

Realtime (AppSync `onEvent(id)`): the only channel a user may subscribe to is
`id=chat-<their Cognito sub>`; a subscription resolver refuses any other. It
carries `agent_typing`, `message` (every stored message of the user's chats, with
a presigned `media.url`) and `message_failed`. The backend publishes with IAM; a
browser can listen but never publish.

## Not included yet

- Streaming the answer token by token (the answer arrives whole).
- Search inside the messages (it needs a search engine such as Amazon OpenSearch
  Service) and unread counters.
- Grouping a burst of messages into one agent turn (today each POST is one turn,
  answered in order per chat).
- A `deploy` script that wraps `cdk deploy --profile` for the SSO profile.
- Filling `frontend/.env` from the stack outputs after a deploy (API URL,
  AppSync URL, Cognito ids) instead of asking for them at generation.
- Terraform as an alternative to CDK: no ARKHO template ships Terraform yet.
