"""Chat helpers shared by the functions under src/lambda/chat.

The web chat is a direct conversation between a signed-in user (Cognito) and
the AI agent. Every exchange is stored in DynamoDB and announced on the AppSync
realtime API, so the front sees the answer live (docs/CHAT_API.md).

Split by concern so each function imports only what it uses:

* ``store``          - the conversations and messages tables
* ``messages``       - a stored message as the web gets it
* ``media``          - the media bucket: presigned uploads and downloads, file rules
* ``realtime``       - publishing events to AppSync (one channel per user)
* ``http``           - request parsing shared by the API handlers
* ``agent``          - the AI agent's queue, rate limit and sessions
* ``agent_settings`` - the agent's live memory and rate limit
* ``voice``          - the voice settings (Polly, reply mode, language)
* ``transcription``  - voice notes as text (Amazon Transcribe)
* ``speech``         - an answer told aloud (Amazon Polly)
* ``vision``         - images and documents read by a Bedrock model (optional)
* ``usage``          - usage events and their estimated cost
"""
