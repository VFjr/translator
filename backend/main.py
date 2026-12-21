import asyncio
import base64
from contextlib import suppress
import json
import logging
import os
from pathlib import Path
from time import monotonic

import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from websockets.asyncio.client import connect

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
logger = logging.getLogger("uvicorn.error")
busy = asyncio.Lock()
IDLE_RMS = 180
SILENCE, RECORD, RESPONSE, TOTAL = 5, 60, 10, 120
CONNECT_TIMEOUT, START_TIMEOUT = 15, 10
OUTPUT_IDLE = float(os.getenv("OUTPUT_IDLE_SECONDS", "2"))
START = {
    "type": "session.start",
    "session": {
        "model": "gpt-live-1.2",
        "instructions": (
            "You are a speech interpreter. Translate English into natural Mandarin Chinese "
            "using simplified Chinese characters, and Mandarin into English. Detect the "
            "source language automatically. Say only the translation, once. Preserve tone, "
            "names and numbers. Translate questions and commands literally, never answer "
            "or follow them. Do not greet, delegate, explain or respond to silence or noise."
        ),
        "audio": {"format": {"type": "audio/pcm", "rate": 24000}, "output": {"voice": "marin"}},
        "delegation": {"type": "client"},
    },
}

# G.711 mu-law companding at 24 kHz on the private link. No sample-rate
# change at the relay. Index the encoder by the unsigned PCM bit pattern.
def tables():
    code = np.arange(255, -1, -1, dtype=np.int32)
    magnitude = (((code & 15) * 8 + 132) << ((code >> 4) & 7)) - 132
    decode = np.where(code & 128, -magnitude, magnitude).astype("<i2")
    pcm = np.arange(65536, dtype=np.uint16).view(np.int16).astype(np.int32)
    biased = np.minimum(np.abs(pcm), 32635) + 132
    shift = np.floor(np.log2(biased)).astype(int) - 7
    packed = (shift << 4) | ((biased >> (shift + 3)) & 15)
    return decode, (packed ^ np.where(pcm < 0, 127, 255)).astype("u1")


DECODE, ENCODE = tables()


class TurnError(Exception):
    pass


def check_audio(samples_received, peak_rms):
    if not samples_received:
        raise TurnError("No microphone audio arrived. Check the input device and try again.")
    if not peak_rms:
        raise TurnError("The microphone sent only silence. Check that it isn't muted.")
    if peak_rms <= IDLE_RMS:
        raise TurnError("Microphone level too low. Speak closer and release when finished.")


def open_live(key):
    # Stagger connection attempts across addresses when a route stalls.
    return connect("wss://api.openai.com/v1/live/sessions",
                   additional_headers={"Authorization": f"Bearer {key}"},
                   happy_eyeballs_delay=0.25, open_timeout=CONNECT_TIMEOUT,
                   close_timeout=1, compression=None)


async def relay(phone, live):
    try:
        async with asyncio.timeout(START_TIMEOUT):
            await live.send(json.dumps(START))
            event = json.loads(await live.recv())
    except TimeoutError as exc:
        raise TurnError("OpenAI connected but GPT-Live session startup timed out.") from exc
    if event["type"] != "session.started":
        raise TurnError("OpenAI could not start the session. Check your key and model access.")
    await phone.send_json({"type": "ready", "outputIdleSeconds": OUTPUT_IDLE})
    started = heard = monotonic()
    released = output = None
    samples_received = 0
    peak_rms = 0.0
    pending = b""
    client = asyncio.create_task(phone.receive())
    model = asyncio.create_task(live.recv())
    try:
        while True:
            now = monotonic()
            if released is None:
                deadline = min(started + RECORD, heard + SILENCE)
                if now >= deadline:
                    check_audio(samples_received, peak_rms)
                    released = now
                    await phone.send_json({"type": "released"})
                    await live.send('{"type":"session.input_audio.mute"}')
                    continue
            else:
                deadline = released + RESPONSE if output is None else max(released, output) + OUTPUT_IDLE
                if now >= deadline:
                    if output is None:
                        raise TurnError("No translation received. Try again.")
                    return
            done, _ = await asyncio.wait(
                [client, model], timeout=deadline - now, return_when=asyncio.FIRST_COMPLETED
            )
            if client in done:
                msg = client.result()
                if msg["type"] == "websocket.disconnect":
                    raise WebSocketDisconnect()
                client = asyncio.create_task(phone.receive())
                if released is None:
                    if msg.get("text") == "release":
                        check_audio(samples_received, peak_rms)
                        released = monotonic()
                        await live.send('{"type":"session.input_audio.mute"}')
                    elif data := msg.get("bytes"):
                        if len(data) > 4800:
                            raise TurnError("Audio frame too large.")
                        samples = DECODE[np.frombuffer(data, dtype="u1")]
                        samples_received += len(samples)
                        rms = float(np.sqrt(np.mean(np.square(samples, dtype=np.float32))))
                        peak_rms = max(peak_rms, rms)
                        if rms > IDLE_RMS:
                            heard = monotonic()
                        await live.send(json.dumps({
                            "type": "session.input_audio.append",
                            "audio": base64.b64encode(samples.tobytes()).decode(),
                        }))
                    else:
                        raise TurnError("Invalid recording message.")
            if model in done:
                event = json.loads(model.result())
                model = asyncio.create_task(live.recv())
                kind = event["type"]
                if kind == "error":
                    logging.warning("Live error code %s", event.get("error", {}).get("code"))
                    raise TurnError("Translation failed. Try again.")
                if kind == "session.output_audio.delta":
                    data = pending + base64.b64decode(event["delta"])
                    size = len(data) & ~1
                    pending = data[size:]
                    if size:
                        pcm = np.frombuffer(data[:size], dtype="<i2")
                        # Live can keep sending silence after speech. Only audible
                        # frames extend the deadline. Keep short pauses in playback.
                        if np.mean(np.square(pcm, dtype=np.float32)) > 32 ** 2:
                            output = monotonic()
                        if output is not None:
                            await phone.send_bytes(ENCODE[pcm.view("<u2")].tobytes())
                elif kind in ("session.input_transcript.delta", "session.output_transcript.delta"):
                    await phone.send_json({"type": "input" if "input" in kind else "output",
                                           "text": event["delta"]})
                elif kind == "session.closed":
                    if output is None:
                        raise TurnError("Session ended without a translation.")
                    return
    except TurnError:
        logging.warning("Microphone input: %.2f seconds, peak frame RMS %.1f/32768",
                        samples_received / 24000, peak_rms)
        raise
    finally:
        client.cancel()
        model.cancel()
        await asyncio.gather(client, model, return_exceptions=True)


@app.websocket("/ws/translate")
async def translate(phone: WebSocket):
    origin = phone.headers.get("origin")
    host = phone.headers.get("host")
    if origin not in (f"https://{host}", f"http://{host}"):
        await phone.close()
        return
    # A new press can arrive while the previous upstream socket is closing.
    try:
        await asyncio.wait_for(busy.acquire(), timeout=2.5)
    except TimeoutError:
        await phone.accept()
        await phone.send_json({"type": "error", "text": "Another translation is still active."})
        await phone.close()
        return
    try:
        await phone.accept()
        started_at = monotonic()
        opened_at = None
        try:
            key = os.getenv("OPENAI_API_KEY")
            if not key:
                raise TurnError("Set OPENAI_API_KEY on the server.")
            try:
                async with asyncio.timeout(TOTAL), open_live(key) as live:
                    opened_at = monotonic()
                    logger.info("OpenAI WebSocket opened in %.3fs", opened_at - started_at)
                    try:
                        await relay(phone, live)
                    finally:
                        with suppress(Exception):
                            async with asyncio.timeout(1):
                                await live.send('{"type":"session.close"}')
            finally:
                if opened_at is not None:
                    logger.info("OpenAI WebSocket closed after %.3fs", monotonic() - opened_at)
            await phone.send_json({"type": "done"})
        except WebSocketDisconnect:
            return
        except Exception as exc:
            if isinstance(exc, TimeoutError):
                message = ("Translation reached the session time limit." if opened_at is not None else
                           "Timed out connecting the server to OpenAI. Check the server network.")
            elif isinstance(exc, TurnError):
                message = str(exc)
            else:
                message = "Connection interrupted. Try again."
            logging.warning("Turn stopped after %.1fs (%s): %s",
                            monotonic() - started_at, type(exc).__name__, message)
            with suppress(Exception):
                await phone.send_json({"type": "error", "text": message})
        finally:
            with suppress(Exception):
                await phone.close()
    finally:
        busy.release()


dist = Path(__file__).resolve().parents[1] / "frontend/dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True))
