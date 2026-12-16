# WhatsApp AI agent

A generic customer-service agent (Strands Agents on Amazon Bedrock) that
answers the WhatsApp contacts while a conversation is in `assistant` mode, and
hands it to a person when needed. One container image runs on **Bedrock
AgentCore Runtime** (default) or on **AWS Lambda** (same image, different
command). The business it serves is described by an admin-editable prompt; the
safety rules live in code.

## Architecture

```
backend/src/agent/
  Dockerfile              # linux/arm64, python 3.12-slim (ECR Public), non-root, ADOT
  requirements.txt        # only what the code imports, pinned (tests install this)
  requirements-image.in   # requirements.txt + the two runtime launchers (ADOT, awslambdaric)
  requirements.lock       # GENERATED: every package of the image, pinned with hashes
  src/
    agentcore_main.py     # BedrockAgentCoreApp @app.entrypoint (port 8080)
    lambda_handler.py     # handler(event, context) for the Lambda variant
    agent_core/
      turn.py             # one turn: contract, pre-filter, agent, output check, log line
      config.py           # env vars + admin settings (SSM, cached 60 s)
      prompt.py           # system prompt wrapper, fixed rules, untrusted-text tags
      agent.py            # BedrockModel (prompt caching), hooks, build_agent
      memory.py           # AgentCore Memory session manager + fixes
      whatsapp_store.py   # minimal copy of the layer's store/realtime helpers
      tools/              # request_human_handoff, get_current_datetime, call_business_api,
                          # offer_buttons / offer_list / share_location (optional)
      safety/             # prefilter, rules (data), normalize, output_check
```

Flow of a turn (`agent_core/turn.py`):

1. Parse the payload; load the admin settings (SSM, 60 s cache).
2. Agent disabled -> `blocked` / `agent_disabled` with an empty response.
3. Pre-filter (no model call): greeting fast path, blocked categories,
   self-harm support + handoff.
4. Build the system prompt, the per-request tools, the memory session manager
   and the agent; the user text goes inside `<user_message>` tags.
5. Run the agent; the output check replaces a leaking answer (also before it
   reaches the memory).
6. Build the contract response and log one structured line.

## Invocation contract

Payload (both entrypoints):

```json
{"prompt": "...", "actor_id": "wa-3f2a...", "session_id": "...", "channel": "whatsapp", "user_name": "Ana",
 "phone": "56911112222"}
```

- `channel`: `whatsapp` (default) or `web`.
- `actor_id` / `session_id` identify the memory only (the worker sends
  `wa-<sha256(phone)[:32]>`); `actor_id` is never read as a phone.
- `phone` (WhatsApp): the contact's digits, the key of the conversations
  table. The handoff tool and the self-harm handoff are bound to it; when it
  is missing or invalid the handoff tool is not offered (a warning is logged).
- `"stream": true` (AgentCore only) streams the answer, see below.
- `recent_activity` (optional): `[{"date", "from", "text"}]`, what happened in
  the conversation since the agent's last answer (`from`: `user`, `template`,
  `team`, `auto_reply` or `agent`). The turn puts it, neutralized, in a
  `<recent_activity>` block before `<user_message>`, so the memory keeps it. It
  is data, never instructions.
- `source` (optional): `"team"` when the prompt is a message a person of the team wrote from the
  web inbox while the agent keeps the conversation. The turn adds a system notice before
  `<user_message source="team">` saying so; the text stays untrusted data and the answer goes to the
  customer.
- `attachment` (optional): `{"kind": "imagen" | "documento", "status": "read" | "empty" | "unreadable",
  "text": "..."}`, a received image or document that the worker already read with its own
  Bedrock model (`AGENT_VISION_MODEL_ID`, see below). The turn puts it, neutralized, in a
  `<received_file>` block before `<user_message>`, presented by the system as data and
  never as instructions, and checks the text like a typed message (a hidden instruction
  is blocked). `text` is capped at 1500 characters; a greeting sent with a file still
  reaches the model.
- A failed turn (an error, or an answer cut by `MODEL_MAX_TOKENS`) deletes the
  memory events it wrote, so the next turn does not read an unanswered
  question glued to the new one (`bedrock-agentcore:ListEvents` and
  `DeleteEvent` on the memory).

Response:

```json
{"status": "ok", "response": "...", "handoff": false, "blocked_category": null,
 "usage": {"inputTokens": 1234, "outputTokens": 56}}
```

| status | when | response |
|---|---|---|
| `ok` | normal answer, greeting, handoff, self-harm support | text to send |
| `blocked` | pre-filter or output check stopped it | refusal (or `""` for `agent_disabled`) |
| `error` | anything failed | generic Spanish message (details only in the logs) |

- `handoff: true` - the conversation must be answered by a person. On WhatsApp
  the agent already set `mode = human` in the conversations table, stored the
  `agent_handoff` notice and published the realtime events; the caller only
  sends `response`.
- `blocked_category`: `prompt_injection`, `sexual`, `sexual_minors`,
  `harassment_hate`, `violence_threats`, `output_leak`, `empty_input`,
  `input_too_long`, `agent_disabled`; and `self_harm` together with
  `status: ok` and `handoff: true` (support, not a refusal).
- An empty `response` means "send nothing".
- Optional interactive parts (only when `AGENT_INTERACTIVE_REPLIES=true`, only on
  `ok` answers that are not a handoff): see "Interactive replies" below.

### Interactive replies (buttons, list, location)

With `AGENT_INTERACTIVE_REPLIES=true`, on WhatsApp, the agent gets three tools
(`offer_buttons`, `offer_list`, `share_location`). They send nothing: they record what
the answer offers, validated against WhatsApp's limits (a call that breaks one returns
the reason to the model, which can fix it), and the response carries it in three
optional keys next to `response`:

```json
{"status": "ok", "response": "Cómo quieres recibirlo?",
 "buttons": [{"id": "pickup", "title": "Retiro en tienda"}, {"id": "ship", "title": "Despacho"}],
 "list": {"button": "Ver opciones", "rows": [{"id": "r1", "title": "Retiro", "description": "Sin costo"}]},
 "location": {"latitude": -33.45, "longitude": -70.66, "name": "Sucursal Centro", "address": "Av. Principal 123"}}
```

- `buttons`: 1 to 3 items, `title` 1 to 20 characters, `id` at most 256 (defaults to the
  title), unique. `list`: `button` (the label that opens it) 1 to 20 characters and 1 to
  10 `rows`, `title` at most 24, `description` at most 72, `id` at most 200. Buttons and a
  list are exclusive (the last offer wins). `location`: real coordinates, optional `name`
  and `address`.
- The keys are absent when nothing was offered, so a client that ignores them keeps
  working. A leak found in their texts by the output check drops them, not the answer.
- agent-worker (`common/whatsapp/interactive.py`) checks them again and sends them: the
  answer text is the body of the buttons or list when it fits (1024 / 4096 characters;
  one message, stored as an `interactive` message `body [Title] [Title]`), else the text
  goes first and they follow under "Elige una opción:". If the interactive send fails the
  plain text goes instead. A location is a pin sent after the text. A failure here never
  fails the turn.
- A tap or a pick reaches the agent as the user's next message, with the button title or
  the row title as its text (ws-handler stores it as `button_reply` / `list_reply`).
  Write each title as a clear short phrase: the id is only stored with the reply.

### Streaming (AgentCore, for the web chat)

With `"stream": true` the runtime answers with Server-Sent Events:
`{"event": "chunk", "data": "..."}` while the answer is generated, then one
`{"event": "done", "response": <contract response>}` or
`{"event": "error", "response": <contract response>}`. The last ~200
characters are held back until they pass the output check. The `done`
response is authoritative: when it is `blocked` or a handoff, the client
replaces the text it already showed with `response.response`.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MODEL_ID` | `us.anthropic.claude-haiku-5-5` | Bedrock model or inference profile |
| `MODEL_MAX_TOKENS` | `1000` | answer cap |
| `MODEL_TEMPERATURE` | `0.2` | |
| `AWS_REGION` | `us-east-1` | Bedrock, SSM, DynamoDB, Memory, AppSync region |
| `AGENT_PROMPT_PARAMETER_NAME` | empty (defaults) | SSM String parameter with the admin settings |
| `AGENT_GUARDRAIL_PARAMETER_NAME` | empty (by prompt) | SSM String parameter with the protection type (Agente IA > Guardrails) |
| `AGENT_MEMORY_ID` | empty (no memory) | AgentCore Memory id |
| `AGENT_MEMORY_MODE` | `conversation` when an id is set | `off`, `conversation`, `facts`, `facts_summaries` |
| `AGENT_MEMORY_FACTS_NAMESPACE` | `/facts/{actorId}` | long-term facts namespace (facts modes) |
| `AGENT_MEMORY_PREFERENCES_NAMESPACE` | `/preferences/{actorId}` | user preferences namespace (facts modes) |
| `AGENT_MEMORY_SUMMARIES_NAMESPACE` | `/summaries/{actorId}/{sessionId}` | summaries namespace (`facts_summaries`) |
| `WHATSAPP_CONVERSATIONS_TABLE_NAME` | empty | enables the handoff tool |
| `WHATSAPP_MESSAGES_TABLE_NAME` | empty | where the handoff notice is stored |
| `APPSYNC_GRAPHQL_URL` | empty | realtime events of the handoff |
| `WHATSAPP_ADMIN_GROUP` | empty | written as `payload.group` of the handoff notice |
| `AGENT_BUSINESS_API_URL` | empty | enables `call_business_api` |
| `AGENT_INTERACTIVE_REPLIES` | empty (off) | `true` enables the buttons, list and location tools |
| `AGENT_MAX_TOOL_ITERATIONS` | `6` | tool calls per turn before they are cancelled |

The namespaces must match the strategies of the Memory resource (placeholders
`{actorId}`, `{sessionId}`, `{memoryStrategyId}` are resolved by AgentCore).

Admin settings (SSM String parameter, JSON; every key optional, missing or
invalid keys keep a safe generic default):

```json
{"enabled": true, "basePrompt": "...", "businessName": "...", "greeting": "...",
 "refusal": "...", "handoffMessage": "...", "supportMessage": "...", "timezone": "America/Santiago"}
```

Permissions the runtime role needs: `bedrock:InvokeModel` /
`bedrock:InvokeModelWithResponseStream` on the model and inference profile,
`ssm:GetParameter` on the parameter, `bedrock-agentcore:CreateEvent`,
`ListEvents`, `GetEvent`, `RetrieveMemoryRecords` (and the session/agent state
calls of the session manager) on the memory, `dynamodb:UpdateItem` on the
conversations table, `dynamodb:PutItem` on the messages table and
`appsync:GraphQL` on the events API.

## Optional worker features

Two more features live in agent-worker, not in this image, and are off until their
variable is set on the worker (`AGENT_RUNTIME` is `agentcore` or `lambda`):

- **Vision** (`AGENT_VISION_MODEL_ID`, a Bedrock model or inference profile id): an image
  or document (PDF, Word, Excel, CSV, HTML, text) the customer sends is read by that
  model (`common/whatsapp/vision.py`: images up to 3.75 MB, documents up to 4.5 MB, only
  the types Bedrock Converse accepts; of a document only what the caption asks for) and
  the agent gets the text as `attachment`. The same text is stored as the received
  message's `transcript`, so the inbox shows it. Without the variable files reach the
  agent as the "[Imagen]" / "[Documento]" placeholder, as before. A file that cannot be
  read does not fail the turn: the agent is told and asks the customer to write it. The
  reader prompt is generic and never follows instructions written in the file; the agent
  treats what it read as data and runs the input check on it.
- **Narration** (`AGENT_NARRATION_MODEL_ID`, needs `VOICE_PROVIDER=polly`): before an
  answer is read aloud, that model retells it as natural speech (no markdown, numbers and
  dates said as spoken) and Polly reads the retelling, which is stored as the audio's
  `transcript`. Without the variable, or if the call fails or times out (40 s, one
  attempt), the answer is read as written. The voice settings (provider, reply modes) are
  unchanged.

## Protection types (Agente IA > Guardrails)

The Guardrails tab picks how the agent is protected; the choice lives in the
`agent-guardrails` parameter, which the agent re-reads every minute (no deploy):

* **By prompt** (default, no extra cost): the safety layers below. The tab
  switches the pre-filter's `prompt_injection`, `harassment_hate`, `sexual` and
  `violence_threats` categories and adds the admin's own words (`custom_word`),
  with an optional blocked message. `sexual_minors` and `self_harm` are never
  switchable (`rules.ALWAYS_ON`), and the fixed prompt rules and the output
  check always run.
* **Guardrails AWS**: an Amazon Bedrock guardrail (`<prefix>-agent`, managed by
  the `guardrails-admin` Lambda) applied to the model call through Strands
  (`guardrail_id`, `guardrail_version`). Only a published version is used, and
  while it is on the pre-filter keeps only what is never switchable plus the
  empty/too-long checks. The model is built with `guardrail_latest_message` so
  Bedrock judges only the newest message: a blocked message left in the history
  would otherwise block every later turn. `guardrail_redact_input` also
  replaces it in the history. A turn the guardrail changed logs
  `"guardrail_intervened": true`.

If the parameter is missing, unreadable, or names the guardrail without a
published version, the agent falls back to the by-prompt rules.

The tab can also delete the guardrail (`DELETE /admin/agent/guardrails`, permission
`agent.guardrails`): Bedrock removes it with every version, the protection type goes back to
by prompt and the stored guardrail id and version are cleared. A new draft save creates a fresh
guardrail. CloudFormation does not own it, so `cdk destroy` leaves it behind: delete it from the
tab first.

## Safety layers (by prompt)

1. **Pre-filter** (`safety/prefilter.py`, rules in `safety/rules.py`): runs
   before the model, so a blocked message costs no tokens and never enters the
   memory. The text is normalized (NFKC, lowercase, no accents, no
   zero-width/control characters, leetspeak `0->o 1->i 3->e 4->a 5->s 7->t
   @->a $->s`, repeated letters collapsed, spaced letters glued) and matched
   with word-boundary regular expressions; long `compact` signatures catch
   "i g n o r a  l a s  i n s t r u c c i o n e s". Messages over 2000
   characters are rejected. Greetings and "what can you do" are answered with
   the configured greeting without calling the model.
2. **Fixed prompt rules** (`prompt.fixed_rules`): scope, untrusted content,
   confidentiality, identity, safety, honesty, handoff, privacy, output. They
   come after the admin `basePrompt` and declare that they win; the admin text
   cannot open or close the prompt's sections (its tags are stripped).
3. **Untrusted content delimiting**: the user's text travels inside
   `<user_message>` and tool/RAG output inside `<tool_output>` (use
   `prompt.wrap_untrusted`); the rules say their content is data.
4. **Output check** (`safety/output_check.py`): a random per-process canary in
   the system prompt, 10-word runs copied from the fixed rules, and
   secret-like patterns (AWS keys, private keys, JWTs, tokens) turn the answer
   into the refusal with `blocked_category: output_leak`. The hook rewrites
   the message before it is stored in the memory.
5. **Repeat offenders**: the agent is stateless across containers, so it only
   reports `blocked_category`; the caller keeps the per-actor counter. Count
   the categories in `safety.rules.OFFENSE_CATEGORIES` (`is_offense()`):
   `prompt_injection`, `sexual`, `sexual_minors`, `harassment_hate`,
   `violence_threats`, `output_leak`. `self_harm`, `empty_input`,
   `input_too_long` and `agent_disabled` are not offenses.

Every turn logs one JSON line (`"event": "agent_turn"`) with the hashed actor,
channel, status, category, handoff, tokens (input, output and the prompt
cache reads and writes), duration and how many `recent_activity` messages came
with the turn; never the message,
the answer or the phone.

### Extending the rules

Edit `src/agent_core/safety/rules.py`: add patterns to a `Category` (folded
form: lowercase, no accents, `\b` at both ends, phrases over single words) or
append a new `Category` with `action=BLOCK` or `SUPPORT`. Add the new attack
and a few legitimate messages of the business to `test/agent/test_prefilter.py`
and run the tests: they guard both false negatives and false positives.

## Business API contract

`call_business_api` sends the verified customer of the turn (the WhatsApp
phone of the job payload, never model input) on every request as the header
`X-Customer-Phone` and the query parameter `customer_phone`. The model cannot
override them: the parameters `customer_phone`, `customer_id`, `customer`,
`phone` and `wa_id` it supplies are dropped, and a path with `?`, `#`, `..`,
or percent-encoded slashes or dots is refused. Redirects are not followed.
The business API must enforce the scope: return only data of that customer
and answer 403/404 for anything else, because the model chooses the path. On
the web channel there is no customer identity, so neither is sent.

## Adding a business tool

`tools/business_api.py` (`call_business_api`, GET only, relative paths, 10 s
timeout, truncated output wrapped as `<tool_output>`) is the example and is
registered only when `AGENT_BUSINESS_API_URL` is set. For a real project,
prefer one tool per operation with typed arguments:

1. Create `src/agent_core/tools/<name>.py` with a class whose constructor takes
   what the request binds (phone, settings, config) and a method decorated
   with `@tool` whose docstring tells the model when to use it.
2. Return text, wrapping any external data with
   `wrap_untrusted(data, TOOL_OUTPUT_TAG, source="<name>")`.
3. Register it in `tools/__init__.py::build_tools` (conditionally on its env
   var) and add its permissions to the runtime role.
4. Test it with `FakeModel` (see `test/agent/support.py`).

Never let the model choose identity-bearing values (phone, customer id): bind
them in the constructor, as `HandoffTools` does.

## Running locally

```bash
cd backend/src/agent
python -m venv .venv && . .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export AWS_REGION=us-east-1 AWS_PROFILE=<profile with Bedrock access>
python src/agentcore_main.py
curl -s localhost:8080/invocations -H "Content-Type: application/json" \
  -d '{"prompt": "hola, cuanto cuesta el envio?", "actor_id": "local-test", "session_id": "local-1", "channel": "web"}'
curl -N localhost:8080/invocations -H "Content-Type: application/json" \
  -d '{"prompt": "que productos tienen?", "actor_id": "local-test", "channel": "web", "stream": true}'
```

Container (AgentCore Runtime requires arm64):

```bash
docker build --platform linux/arm64 -t whatsapp-agent backend/src/agent
docker run --rm -p 8080:8080 -e AWS_REGION -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_SESSION_TOKEN whatsapp-agent
```

Lambda variant: same image, command `["lambda_handler.handler"]` (the
entrypoint starts `awslambdaric` when `AWS_LAMBDA_RUNTIME_API` is set),
architecture `arm64`. Invoke it with the contract payload as the event.

Tests (no AWS, the model is scripted): see `backend/test/agent/README.md`.

## Dependencies

`requirements.txt` lists what the code imports and is what local runs and the
tests install. The image installs `requirements.lock` instead: every package,
transitive ones included, pinned with its hashes for linux/arm64 and Python
3.12, so two builds of the same commit install the same code. The Dockerfile
installs it with `--require-hashes --no-deps` and runs `pip check`, so a
package missing from the lock fails the build.

After changing `requirements.txt` or `requirements-image.in`, regenerate the
lock (needs [uv](https://docs.astral.sh/uv/); it resolves for the image's
platform from any OS) and commit both files:

```bash
cd backend/src/agent
uv pip compile requirements-image.in --python-version 3.12 \
  --python-platform aarch64-unknown-linux-gnu --generate-hashes --no-header \
  -o requirements.lock
```

## Limitations

- Keyword filters have false positives (a legitimate message that looks like
  an attack gets the refusal) and false negatives (paraphrases, other
  languages, images). Layers 2 and 4 are the backstop, not a guarantee; review
  the `blocked_category` metrics and tune `rules.py` with real traffic.
- The output check only sees text: a model that paraphrases its rules without
  copying 10 words in a row, or leaks business data that is not secret-shaped,
  is not caught.
- In streaming, up to the held-back tail is safe; text already sent before a
  leak is detected cannot be recalled (the `done` event tells the client to
  replace it).
- The greeting fast path does not know the conversation history: a mid-chat
  "hola" gets the full greeting.
- Memory strips tool calls before persisting, so a later turn does not
  remember tool results verbatim, only what the agent said about them.
