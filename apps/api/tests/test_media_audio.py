import base64
import io
import json
import wave
from contextlib import asynccontextmanager

import httpx
import pytest

from alcuin_api import media_audio as audio
from alcuin_api.config import ProviderConfig

PROVIDER = ProviderConfig(
    "openai-compatible", "test-only", "https://api.openai.com/v1", "", "", (), ()
)
WAV = b"RIFF" + bytes(4) + b"WAVE" + bytes(32)


@pytest.mark.parametrize(
    ("mime", "data", "extension"),
    [
        ("audio/wav", WAV, "wav"),
        ("audio/mp4", bytes(4) + b"ftypM4A ", "m4a"),
        ("video/mp4", bytes(4) + b"ftypM4A ", "m4a"),
        ("application/octet-stream", WAV, "wav"),
        ("audio/mpeg", b"\xff\xfb\x90\x64", "mp3"),
        ("audio/ogg;codecs=opus", b"OggS\x00test", "ogg"),
        ("audio/webm;codecs=opus", b"\x1a\x45\xdf\xa3\x42\x82\x84webm", "webm"),
    ],
)
async def test_transcription_upload(mime, data, extension):
    def upstream(request):
        assert str(request.url) == "https://api.openai.com/v1/audio/transcriptions"
        assert request.headers["authorization"] == "Bearer test-only"
        assert f'filename="recording.{extension}"'.encode() in request.content
        assert (
            data in request.content
            and audio.TRANSCRIPTION_MODEL.encode() in request.content
        )
        return httpx.Response(200, json={"text": "  Hello 世界  "})

    assert (
        await audio.transcribe_audio(
            PROVIDER, data, mime, transport=httpx.MockTransport(upstream)
        )
        == "Hello 世界"
    )


@pytest.mark.parametrize(
    ("data", "mime", "code"),
    [
        (b"", "audio/wav", "empty_audio"),
        (WAV, "audio/webm", "invalid_audio_format"),
        (WAV, "text/plain", "invalid_audio_format"),
        (bytes(audio.MAX_AUDIO_BYTES + 1), "audio/wav", "audio_too_large"),
    ],
)
async def test_recording_validation_precedes_upload(data, mime, code):
    with pytest.raises(audio.MediaAudioError) as e:
        await audio.transcribe_audio(
            PROVIDER, data, mime, transport=httpx.MockTransport(lambda _: pytest.fail())
        )
    assert e.value.code == code


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [
        (200, {"text": " "}, "empty_transcript"),
        (200, [], "audio_provider_error"),
        (429, {"error": "test-only"}, "audio_provider_error"),
    ],
)
async def test_transcription_failure(status, body, code):
    calls = []

    def upstream(request):
        calls.append(request)
        return httpx.Response(status, json=body)

    with pytest.raises(audio.MediaAudioError) as e:
        await audio.transcribe_audio(
            PROVIDER, WAV, "audio/wav", transport=httpx.MockTransport(upstream)
        )
    assert e.value.code == code and "test-only" not in str(e.value) and len(calls) == 1


def realtime(events, requests):
    class Socket:
        async def send(self, message):
            requests.append(json.loads(message))

        async def recv(self):
            return json.dumps(events.pop(0))

    @asynccontextmanager
    async def connector(url, *, additional_headers, max_size):
        assert url == f"wss://api.openai.com/v1/realtime?model={audio.SPEECH_MODEL}"
        assert additional_headers == {"Authorization": "Bearer test-only"}
        yield Socket()

    return connector


DONE = {"type": "response.done", "response": {"status": "completed"}}


def delta(chunk):
    return {
        "type": "response.output_audio.delta",
        "delta": base64.b64encode(chunk).decode(),
    }


async def test_read_aloud_wav_and_request():
    requests = []
    text = "好" * audio.MAX_SPEECH_CHARS
    data, mime = await audio.synthesize_speech(
        PROVIDER,
        text,
        transport=realtime([delta(b"12"), delta(b"34"), DONE], requests),
    )
    assert mime == "audio/wav"
    with wave.open(io.BytesIO(data)) as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
            24000,
            1,
            2,
        )
        assert wav.readframes(2) == b"1234"
    [request] = requests
    assert request["type"] == "response.create"
    assert request["response"]["input"][0]["content"][0] == {
        "type": "input_text",
        "text": text,
    }
    assert request["response"]["audio"]["output"]["format"] == {
        "type": "audio/pcm",
        "rate": 24000,
    }


@pytest.mark.parametrize("text", [" ", "好" * (audio.MAX_SPEECH_CHARS + 1)])
async def test_read_aloud_rejects_invalid_text_before_connection(text):
    with pytest.raises(audio.MediaAudioError) as e:
        await audio.synthesize_speech(
            PROVIDER, text, transport=lambda *a, **kw: pytest.fail()
        )
    assert e.value.status_code in (413, 422)


@pytest.mark.parametrize(
    "events",
    [
        [DONE],
        [delta(b"1"), DONE],
        [delta(b"12345")],
        [{"type": "response.output_audio.delta", "delta": "?"}],
        [delta(b"12"), {"type": "response.done", "response": {"status": "incomplete"}}],
        [{"type": "error", "error": {"message": "test-only"}}],
    ],
)
async def test_speech_discards_unusable_output(events, monkeypatch):
    monkeypatch.setattr(audio, "_MAX_PCM_BYTES", 4)
    requests = []
    with pytest.raises(audio.MediaAudioError) as e:
        await audio.synthesize_speech(
            PROVIDER, "Hello", transport=realtime(events.copy(), requests)
        )
    assert e.value.code == "audio_provider_error" and "test-only" not in str(e.value)
    assert len(requests) == 1
