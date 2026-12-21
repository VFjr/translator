import asyncio
import base64
import json

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend import main

client = TestClient(main.app)
url = "/ws/translate"
headers = {"origin": "https://testserver"}
speech = bytes([151, 23]) * 240


class Live:
    def __init__(self):
        self.events = asyncio.Queue()
        self.sent = []
        self.reply = True

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    async def recv(self):
        return json.dumps(await self.events.get())

    async def send(self, raw):
        message = json.loads(raw)
        self.sent.append(message["type"])
        match message["type"]:
            case "session.start":
                assert message["session"]["model"] == "gpt-live-1.2"
                self.events.put_nowait({"type": "session.started"})
            case "session.input_audio.append":
                self.pcm = base64.b64decode(message["audio"])
            case "session.input_audio.mute" if self.reply:
                for side, text in [("input", "Hello"), ("output", "你好")]:
                    self.events.put_nowait({"type": f"session.{side}_transcript.delta", "delta": text})
                for part in [self.pcm[:5], self.pcm[5:]]:
                    self.events.put_nowait({"type": "session.output_audio.delta",
                                            "delta": base64.b64encode(part).decode()})


@pytest.fixture
def live(monkeypatch):
    stub = Live()
    monkeypatch.setenv("OPENAI_API_KEY", "test-only")
    monkeypatch.setattr(main, "connect", lambda *a, **kw: stub)
    monkeypatch.setattr(main, "OUTPUT_IDLE", 0.03)
    return stub


@pytest.mark.parametrize("auto", [True, False])
def test_translate(live, monkeypatch, auto, caplog):
    caplog.set_level("INFO", logger="uvicorn.error")
    if auto:
        monkeypatch.setattr(main, "SILENCE", .05)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["type"] == "ready"
        ws.send_bytes(speech)
        if auto:
            assert ws.receive_json()["type"] == "released"
        else:
            ws.send_text("release")
        assert ws.receive_json() == {"type": "input", "text": "Hello"}
        assert ws.receive_json() == {"type": "output", "text": "你好"}
        assert ws.receive_bytes() + ws.receive_bytes() == speech
        assert ws.receive_json()["type"] == "done"
    assert [line.split()[2] for line in caplog.messages if line.startswith("OpenAI WebSocket ")] == [
        "opened", "closed"
    ]
    assert len(live.pcm) == 960
    assert live.sent[-1] == "session.close"


@pytest.mark.parametrize("case", ["silent", "no-reply", "disconnect", "total", "record-limit"])
def test_shutdown(case, live, monkeypatch):
    live.reply = False
    limit = {"silent": "SILENCE", "no-reply": "RESPONSE", "total": "TOTAL", "record-limit": "RECORD"}
    if case in limit:
        monkeypatch.setattr(main, limit[case], .05)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["type"] == "ready"
        if case == "disconnect":
            ws.close()
        else:
            if case in ("silent", "record-limit"):
                ws.send_bytes(bytes([255]) * 480)
            if case == "no-reply":
                ws.send_bytes(speech)
                ws.send_text("release")
            assert ws.receive_json()["type"] == "error"
    assert live.sent[-1] == "session.close"


def test_foreign_origin(live):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(url, headers={"origin": "https://other.test"}):
            pytest.fail("unexpected connection")
    assert not live.sent


def test_static_files(live):
    if not main.dist.is_dir():
        pytest.skip("Build frontend first")
    for path in ("/", "/capture.js", "/manifest.webmanifest", "/icon-180.png", "/sw.js"):
        assert client.get(path).status_code == 200
    for path in ("/.env", "/backend/main.py"):
        assert client.get(path).status_code == 404
    assert not live.sent


@pytest.mark.parametrize("frame, reason", [
    (None, "No microphone audio"),
    (bytes([255]) * 480, "only silence"),
    (bytes([239, 111]) * 240, "level too low"),  # RMS 132, below the 180 cutoff.
])
def test_microphone_diagnostics(live, frame, reason, caplog):
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["type"] == "ready"
        if frame:
            ws.send_bytes(frame)
        ws.send_text("release")
        assert reason in ws.receive_json()["text"]
    assert reason in caplog.text
    assert "peak frame RMS" in caplog.text
    assert live.sent[-1] == "session.close"


@pytest.mark.parametrize("stage, reason", [
    ("connect", "connecting the server to OpenAI"),
    ("startup", "session startup timed out"),
    ("total", "session time limit"),
])
def test_timeout_stage(live, monkeypatch, stage, reason, caplog):
    caplog.set_level("INFO", logger="uvicorn.error")
    if stage == "connect":
        def timeout(url, **kwargs):
            assert kwargs["happy_eyeballs_delay"] == 0.25
            raise TimeoutError()
        monkeypatch.setattr(main, "connect", timeout)
    elif stage == "startup":
        async def stalled_recv():
            await asyncio.sleep(30)
        monkeypatch.setattr(live, "recv", stalled_recv)
        monkeypatch.setattr(main, "START_TIMEOUT", 0.03)
    else:
        monkeypatch.setattr(main, "TOTAL", 0.05)
    with client.websocket_connect(url, headers=headers) as ws:
        if stage == "total":
            assert ws.receive_json()["type"] == "ready"
        assert reason in ws.receive_json()["text"]
    assert reason in caplog.text
    assert "test-only" not in caplog.text
    assert caplog.text.count("OpenAI WebSocket opened") == (stage != "connect")
    assert caplog.text.count("OpenAI WebSocket closed") == (stage != "connect")


def test_silent_output_does_not_prolong_playback(live, monkeypatch):
    original_recv = live.recv
    silence = base64.b64encode(bytes(960)).decode()

    async def recv_with_silence():
        if "session.input_audio.mute" in live.sent and live.events.empty():
            await asyncio.sleep(.005)
            return json.dumps({"type": "session.output_audio.delta", "delta": silence})
        return await original_recv()

    monkeypatch.setattr(live, "recv", recv_with_silence)
    monkeypatch.setattr(main, "TOTAL", .5)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["outputIdleSeconds"] == main.OUTPUT_IDLE
        ws.send_bytes(speech)
        ws.send_text("release")
        assert ws.receive_json()["type"] == "input"
        assert ws.receive_json()["type"] == "output"
        assert ws.receive_bytes() + ws.receive_bytes() == speech
        while True:
            message = ws.receive()
            if "text" in message:
                assert json.loads(message["text"])["type"] == "done"
                break
    assert live.sent[-1] == "session.close"
