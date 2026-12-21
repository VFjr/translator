# Echo

When **Hold to speak** appears, press and speak immediately in English or Mandarin, then release.
Echo shows the original and translation and plays the translated speech. Allow microphone
access when the app opens. If prompted to retry, tap the mic once to enable it.
The microphone stays active while the app is visible. The iPhone mic indicator stays on.

## Try it with the local dependencies

From the repository root with Node 24, Python 3.14 and uv installed, prepare a fresh checkout with
the following commands. Skip the installation and build steps if already completed.

```sh
uv venv
uv pip install -r requirements-dev.txt
(cd frontend && npm ci && npm run build)
```

Create a root `.env` using `.env.example` as a template if needed. Set
`OPENAI_API_KEY` to a project key with GPT-Live 1.2 access. Keep it outside the frontend.
Run the server from the project root.

```sh
uv run --no-project --env-file .env .venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Visit http://localhost:8000 on the host. Rebuild the frontend after editing it.
Use a single Uvicorn worker so only one paid session can run at once.

## Docker deployment

Stop any local server on port 8000 first. Compose loads the root `.env` at runtime.
The first build downloads base images and installs dependencies inside Docker.

```sh
docker compose up -d --build
docker compose logs -f
```

Use `docker compose down` to stop. Run the first command again to deploy changes.

### Linux with a Tailscale exit node

If the host can reach PyPI but Docker's bridge times out, use the optional override
for both the build and runtime. Keep the exit node connected.

```sh
docker compose -f compose.yaml -f compose.exit-node.yaml up -d --build
docker compose -f compose.yaml -f compose.exit-node.yaml down
```

Run the first command to start and the second only when you want to stop.
Host networking shares the host's network namespace, including access to local
services. The override removes port publishing and binds Uvicorn directly to
`127.0.0.1:8000` for Tailscale Serve. Use the default Compose setup when bridge
networking works to retain network isolation.

## iPhone and Tailscale

Connect both devices to your tailnet. Either server above listens on loopback.
Check existing Serve routes before assigning the default HTTPS endpoint.

```sh
tailscale serve status
tailscale serve --bg 8000
```

Open the HTTPS URL printed by Serve in iPhone Safari. Choose **Share → Add to Home Screen**.
Microphone access requires HTTPS on the phone. Restrict tailnet access to your devices.
Anyone who can reach this service can use the server's OpenAI account. Do not use Funnel.
To remove this route, run `tailscale serve --bg 8000 off`.

## Session behavior

- In standby the audio processor discards incoming samples without storing or sending them.
  Pressing starts local capture immediately. Compressed audio stays in memory until the
  server is ready, even if you release first. Each recording uses a new
  [GPT-Live WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets).
  Audio is sent to OpenAI. The app saves no recordings or transcript history.
- The private WebSocket uses 24 kHz mono μ-law, about 24 KB/s in each active direction.
  FastAPI converts to and from PCM16 for OpenAI. Text frames carry captions and controls.
- Release stops capture and mutes Live input. Playback waits for release. The server
  also stops recording after five quiet seconds or 60 seconds total. Silence detection
  uses volume, so noise may keep the mic active. Backgrounding cancels the turn and releases the mic. Returning prepares it again.
- The server waits up to ten seconds for initial audio after release and caps the
  entire session at two minutes. Live has no output-audio-finished event. After
  output starts, two seconds without audio after release ends the session while
  queued sound finishes locally. Raise `OUTPUT_IDLE_SECONDS` if long pauses cut off speech.
- The service worker caches static assets. Translation requires network access.

## Checks

```sh
(cd frontend && npm run build)
node --test tests/*.test.mjs
.venv/bin/python -m pytest -q
docker compose config --quiet
```

Tests mock OpenAI. On the iPhone, try a question in each language, verify translation
instead of an answer, listen for clipped endings, then test silence, rapid release,
switching apps and losing the network. Confirm the microphone indicator clears
when hidden and the next press starts a fresh turn after returning. Check the browser
console for "First microphone frame (ms)" on repeated presses (target under 50 ms). Live use incurs API charges.
