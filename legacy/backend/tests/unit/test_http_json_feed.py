"""
Unit tests for HttpJsonFeed and the feed test endpoint.

No network is used: the httpx.AsyncClient used by HttpJsonFeed is
replaced with a fake or talks to a server on this computer, and the POST /api/feeds/{id}/test endpoint tests
monkeypatch HttpJsonFeed.fetch_data.
"""

import asyncio
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from app.api.deps import get_session
from app.core.config import settings
from app.db.base import SQLModel
from app.feeds.http_json import HttpJsonFeed
from app.main import app
from app.models import FeedDefinition
from fastapi.testclient import TestClient
from sqlmodel import Session, create_engine
from sqlmodel.pool import StaticPool


@pytest.fixture
def mock_hub():
    """Create mock DataHub."""
    hub = MagicMock()
    hub.publish_feed_event = AsyncMock()
    return hub


def _http_json_client(payload, captured, *, error=None):
    """Build a fake httpx.AsyncClient context manager serving payload."""
    mock_response = MagicMock()
    mock_response.json.return_value = payload
    if error is not None:
        mock_response.raise_for_status.side_effect = error
    else:
        mock_response.raise_for_status.return_value = None
    mock_client = AsyncMock()

    async def _fake_request(
        method=None, url=None, headers=None, timeout=None, extensions=None
    ):
        captured.update(
            {
                "method": method,
                "url": url,
                "headers": headers,
                "timeout": timeout,
                "extensions": extensions,
            }
        )
        return mock_response

    mock_client.request.side_effect = _fake_request
    mock_cm = AsyncMock()
    mock_cm.__aenter__.return_value = mock_client
    mock_cm.__aexit__.return_value = False
    return mock_cm, mock_client


def _resolve(monkeypatch, *answers):
    """Make every name resolve to these addresses; returns the list of names looked up."""
    looked_up = []

    async def fake_getaddrinfo(self, host, port, **_):
        looked_up.append(host)
        return [(None, None, None, "", (address, port)) for address in answers]

    monkeypatch.setattr(asyncio.BaseEventLoop, "getaddrinfo", fake_getaddrinfo)
    return looked_up


@pytest.fixture
def local_server():
    """A JSON server on 127.0.0.1 that records each request and redirects /away."""
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append((self.path, self.headers["Host"]))
            away = self.path == "/away"
            self.send_response(302 if away else 200)
            if away:
                self.send_header("Location", "/secret")
            self.end_headers()
            self.wfile.write(b"{}" if away else b'{"ok": true}')

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_port, seen
    server.shutdown()
    server.server_close()


class TestHttpJsonTargets:
    """Which addresses a feed may connect to."""

    @pytest.fixture(autouse=True)
    def nothing_listed(self, monkeypatch):
        """Start from the default: only this computer."""
        monkeypatch.setattr(settings, "http_feed_allowed_hosts", [])

    async def test_this_computer_works_by_default(self, mock_hub, local_server):
        """No setting is needed, and the Host header keeps the name."""
        port, seen = local_server
        url = f"http://localhost:{port}/data"
        assert await HttpJsonFeed(uuid4(), {"url": url}, mock_hub).fetch_data() == {
            "ok": True
        }
        assert seen == [("/data", f"localhost:{port}")]

    async def test_falls_back_to_the_next_allowed_address(
        self, mock_hub, local_server, monkeypatch
    ):
        """localhost often resolves to ::1 first, where nothing listens."""
        port, seen = local_server
        _resolve(monkeypatch, "::1", "10.0.0.1", "127.0.0.1")
        url = f"http://localhost:{port}/data"
        assert await HttpJsonFeed(uuid4(), {"url": url}, mock_hub).fetch_data() == {
            "ok": True
        }
        assert len(seen) == 1

    @pytest.mark.parametrize(
        ("listed", "address"),
        [
            ([], "93.184.216.34"),
            ([], "192.168.1.20"),
            (["other.example"], "93.184.216.34"),
            (["example"], "93.184.216.34"),
            # A listed name does not open private or special addresses.
            (["feed.example"], "192.168.1.20"),
            (["feed.example"], "169.254.169.254"),
            (["feed.example"], "100.64.0.1"),
            (["feed.example"], "0.0.0.0"),
            (["feed.example"], "224.0.0.1"),
            (["feed.example"], "::ffff:10.0.0.1"),
            (["feed.example"], "fd00::1"),
            (["feed.example"], "fe80::1"),
            (["feed.example"], "fec0::1"),
            (["feed.example"], "64:ff9b::a00:1"),
            (["feed.example"], "2002:a00:1::"),
            (["10.0.0.0/24"], "10.0.1.1"),
        ],
    )
    async def test_refused_before_connecting(
        self, mock_hub, monkeypatch, listed, address
    ):
        """A refused target raises and no request is sent."""
        monkeypatch.setattr(settings, "http_feed_allowed_hosts", listed)
        _resolve(monkeypatch, address)
        feed = HttpJsonFeed(uuid4(), {"url": "http://feed.example/"}, mock_hub)
        with patch("app.feeds.http_json.httpx.AsyncClient") as client:
            with pytest.raises(ValueError, match="HTTP_FEED_ALLOWED_HOSTS"):
                await feed.fetch_data()
        client.assert_not_called()

    @pytest.mark.parametrize(
        ("listed", "answers", "used"),
        [
            (["feed.example"], ["10.0.0.1", "93.184.216.34"], "93.184.216.34"),
            (["feed.example"], ["2606:4700::1111"], "[2606:4700::1111]"),
            (["10.0.0.0/24"], ["10.0.0.7"], "10.0.0.7"),
            (["10.0.0.7"], ["::ffff:10.0.0.7"], "10.0.0.7"),
        ],
    )
    async def test_connects_only_to_the_address_it_checked(
        self, mock_hub, monkeypatch, listed, answers, used
    ):
        """One lookup, and the request names the checked address, so a changed answer has no effect."""
        monkeypatch.setattr(settings, "http_feed_allowed_hosts", listed)
        looked_up = _resolve(monkeypatch, *answers)
        captured = {}
        mock_cm, _ = _http_json_client({"a": 1}, captured)
        config = {"url": "http://Feed.Example.:81/x?y=1", "headers": {"host": "evil"}}
        with patch("app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm):
            await HttpJsonFeed(uuid4(), config, mock_hub).fetch_data()
        assert captured["url"] == f"http://{used}:81/x?y=1"
        assert captured["headers"]["host"] == "feed.example.:81"
        assert looked_up == ["feed.example"]

    async def test_redirect_is_an_error_and_not_followed(self, mock_hub, local_server):
        """No hop is followed, so none can leave the permitted host."""
        port, seen = local_server
        feed = HttpJsonFeed(
            uuid4(), {"url": f"http://127.0.0.1:{port}/away"}, mock_hub
        )
        with pytest.raises(httpx.HTTPStatusError, match="302"):
            await feed.fetch_data()
        assert [path for path, _ in seen] == ["/away"]

    async def test_errors_name_the_configured_url(self, mock_hub, local_server):
        """The connection uses an address; the message must not."""
        port, _ = local_server
        url = f"http://localhost:{port}/away"
        with pytest.raises(httpx.HTTPStatusError, match=url):
            await HttpJsonFeed(uuid4(), {"url": url}, mock_hub).fetch_data()

    async def test_slow_lookup_says_so(self, mock_hub, monkeypatch):
        """A bare TimeoutError would show the user an empty message."""

        async def never(self, *_, **__):
            await asyncio.sleep(60)

        monkeypatch.setattr(asyncio.BaseEventLoop, "getaddrinfo", never)
        config = {"url": "http://slow.example/", "timeout": 0.05}
        with pytest.raises(ValueError, match="slow.example took longer"):
            await HttpJsonFeed(uuid4(), config, mock_hub).fetch_data()

    async def test_private_certificate_authority_still_works(
        self, mock_hub, local_server, monkeypatch
    ):
        """SSL_CERT_FILE is read even though proxies are not."""
        monkeypatch.setenv("SSL_CERT_FILE", "no-such-file.pem")
        port, _ = local_server
        feed = HttpJsonFeed(uuid4(), {"url": f"http://127.0.0.1:{port}/"}, mock_hub)
        with pytest.raises(OSError):
            await feed.fetch_data()

    async def test_environment_proxy_is_ignored(
        self, mock_hub, local_server, monkeypatch
    ):
        """A proxy would resolve the name itself, after the check."""
        for name in ("HTTP_PROXY", "http_proxy", "ALL_PROXY"):
            monkeypatch.setenv(name, "http://127.0.0.1:9")
        monkeypatch.delenv("NO_PROXY", raising=False)
        port, _ = local_server
        feed = HttpJsonFeed(uuid4(), {"url": f"http://127.0.0.1:{port}/"}, mock_hub)
        assert await feed.fetch_data() == {"ok": True}

    @pytest.mark.parametrize("url", ["ftp://127.0.0.1/x", "file:///etc/passwd", "x"])
    async def test_only_http_and_https(self, mock_hub, url):
        """Other schemes are refused by name."""
        with pytest.raises(ValueError, match="http or https"):
            await HttpJsonFeed(uuid4(), {"url": url}, mock_hub).fetch_data()


class TestHttpJsonFeed:
    """Tests for HttpJsonFeed.fetch_data (no network)."""

    @pytest.fixture(autouse=True)
    def allow_example(self, monkeypatch):
        """Resolve example.com to one public address and list it."""
        _resolve(monkeypatch, "93.184.216.34")
        monkeypatch.setattr(settings, "http_feed_allowed_hosts", ["example.com"])

    async def test_missing_url_raises_value_error(self, mock_hub):
        """Missing url must raise ValueError with the exact message."""
        feed = HttpJsonFeed(uuid4(), {}, mock_hub)
        with pytest.raises(ValueError, match="url is required in config"):
            await feed.fetch_data()

    async def test_empty_url_raises_value_error(self, mock_hub):
        """Empty-string url is falsy and must raise the same ValueError."""
        feed = HttpJsonFeed(uuid4(), {"url": ""}, mock_hub)
        with pytest.raises(ValueError, match="url is required in config"):
            await feed.fetch_data()

    async def test_method_defaults_to_get(self, mock_hub):
        """No method configured must send GET."""
        captured = {}
        mock_cm, mock_client = _http_json_client({"a": 1}, captured)
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            data = await feed.fetch_data()
        assert captured["method"] == "GET"
        assert mock_client.request.call_count == 1
        assert data == {"a": 1}

    async def test_method_is_uppercased(self, mock_hub):
        """Lowercase method config must be upper-cased before sending."""
        captured = {}
        mock_cm, _ = _http_json_client({"a": 1}, captured)
        feed = HttpJsonFeed(
            uuid4(),
            {"url": "https://example.com/data", "method": "post"},
            mock_hub,
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            await feed.fetch_data()
        assert captured["method"] == "POST"

    async def test_headers_and_timeout_passed_through(self, mock_hub):
        """Configured headers and timeout must reach the HTTP request."""
        captured = {}
        mock_cm, _ = _http_json_client({"a": 1}, captured)
        feed = HttpJsonFeed(
            uuid4(),
            {
                "url": "https://example.com/data",
                "headers": {"Authorization": "Bearer token"},
                "timeout": 3,
            },
            mock_hub,
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            await feed.fetch_data()
        # The checked address is the one connected to; the name stays in Host and TLS.
        assert captured["url"] == "https://93.184.216.34/data"
        assert captured["extensions"] == {"sni_hostname": "example.com"}
        assert captured["headers"] == {
            "Authorization": "Bearer token",
            "Host": "example.com",
        }
        assert captured["timeout"] == 3

    async def test_headers_timeout_defaults(self, mock_hub):
        """No headers/timeout configured must send {} and 10."""
        captured = {}
        mock_cm, _ = _http_json_client({"a": 1}, captured)
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            await feed.fetch_data()
        assert captured["headers"] == {"Host": "example.com"}
        assert captured["timeout"] == 10

    async def test_raise_for_status_errors_propagate(self, mock_hub):
        """HTTP status errors must propagate instead of being swallowed."""
        captured = {}
        mock_cm, _ = _http_json_client(
            {"a": 1}, captured, error=RuntimeError("upstream 500")
        )
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            with pytest.raises(RuntimeError, match="upstream 500"):
                await feed.fetch_data()

    async def test_dict_body_returned_as_is(self, mock_hub):
        """A dict JSON body without path config is returned unchanged."""
        captured = {}
        mock_cm, _ = _http_json_client({"a": 1, "b": 2}, captured)
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {"a": 1, "b": 2}

    async def test_dot_notation_path_extracts_nested_dict(self, mock_hub):
        """A dot-notation path must extract the nested dict value."""
        captured = {}
        payload = {"data": {"metrics": {"cpu": 7}}}
        mock_cm, _ = _http_json_client(payload, captured)
        feed = HttpJsonFeed(
            uuid4(),
            {"url": "https://example.com/data", "path": "data.metrics"},
            mock_hub,
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {"cpu": 7}

    async def test_dot_notation_path_scalar_wrapped(self, mock_hub):
        """A path selecting a scalar must wrap it as {"value": ...}."""
        captured = {}
        payload = {"data": {"metrics": {"cpu": 7}}}
        mock_cm, _ = _http_json_client(payload, captured)
        feed = HttpJsonFeed(
            uuid4(),
            {"url": "https://example.com/data", "path": "data.metrics.cpu"},
            mock_hub,
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {"value": 7}

    @pytest.mark.parametrize(
        "payload", [{}, {"data": {}}, {"data": None}, {"data": []}, {"data": 7}]
    )
    async def test_unresolved_path_returns_missing_status(self, mock_hub, payload):
        """A missing key or non-object intermediate must be explicit missing data."""
        captured = {}
        mock_cm, _ = _http_json_client(payload, captured)
        feed = HttpJsonFeed(
            uuid4(),
            {"url": "https://example.com/data", "path": "data.absent"},
            mock_hub,
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {
                "status": "missing",
                "error": "JSON path not found: data.absent",
            }

    @pytest.mark.parametrize("value", [{}, None, [], 0, False])
    async def test_resolved_empty_or_scalar_value_is_preserved(self, mock_hub, value):
        """Present values must not be mistaken for an unresolved path."""
        captured = {}
        mock_cm, _ = _http_json_client({"a": value}, captured)
        feed = HttpJsonFeed(
            uuid4(), {"url": "https://example.com/data", "path": "a"}, mock_hub
        )
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            expected = value if isinstance(value, dict) else {"value": value}
            assert await feed.fetch_data() == expected

    async def test_unresolved_path_publishes_missing_status(self, mock_hub, monkeypatch):
        """Exercise the run loop with a fake HTTP client and no real sleep."""
        mock_cm, _ = _http_json_client({"data": {}}, {})
        feed = HttpJsonFeed(
            uuid4(),
            {"url": "https://example.com/data", "path": "data.absent"},
            mock_hub,
        )
        sleeps = 0

        async def fake_sleep(_):
            nonlocal sleeps
            sleeps += 1
            if sleeps > 1:
                feed._stop_requested = True

        async def publish_once(*_):
            feed._stop_requested = True

        monkeypatch.setattr("app.feeds.base.asyncio.sleep", fake_sleep)
        mock_hub.publish_feed_event.side_effect = publish_once
        with patch("app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm):
            await feed.run()

        mock_hub.publish_feed_event.assert_awaited_once_with(
            feed.feed_id,
            {"status": "missing", "error": "JSON path not found: data.absent"},
        )

    async def test_non_dict_body_wrapped(self, mock_hub):
        """A list JSON body must be wrapped as {"value": [...]}."""
        captured = {}
        mock_cm, _ = _http_json_client([1, 2], captured)
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {"value": [1, 2]}

    async def test_scalar_body_wrapped(self, mock_hub):
        """A scalar JSON body must be wrapped as {"value": ...}."""
        captured = {}
        mock_cm, _ = _http_json_client(42, captured)
        feed = HttpJsonFeed(uuid4(), {"url": "https://example.com/data"}, mock_hub)
        with patch(
            "app.feeds.http_json.httpx.AsyncClient", return_value=mock_cm
        ):
            assert await feed.fetch_data() == {"value": 42}


@pytest.fixture(name="session")
def session_fixture():
    """Create test database session."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


@pytest.fixture(name="client")
def client_fixture(session: Session):
    """Create test client with database session override."""

    def get_session_override():
        return session

    app.dependency_overrides[get_session] = get_session_override
    client = TestClient(app)
    yield client
    app.dependency_overrides.clear()


class TestFeedTestEndpoint:
    """Tests for POST /api/feeds/{feed_id}/test."""

    def test_unknown_id_returns_404(self, client: TestClient):
        """Testing an unknown feed id must return 404 Feed not found."""
        response = client.post(f"/api/feeds/{uuid4()}/test")

        assert response.status_code == 404
        assert response.json()["detail"] == "Feed not found"

    def test_success_envelope(
        self, client: TestClient, session: Session, monkeypatch
    ):
        """A successful fetch must return {success: true, data, timestamp}."""
        feed = FeedDefinition(
            type="http_json",
            name="JSON Feed",
            config_json='{"url": "https://example.com/data"}',
        )
        session.add(feed)
        session.commit()

        async def fake_fetch_data(self):
            return {"cpu": 1}

        monkeypatch.setattr(HttpJsonFeed, "fetch_data", fake_fetch_data)

        response = client.post(f"/api/feeds/{feed.id}/test")

        assert response.status_code == 200
        body = response.json()
        assert body["success"] is True
        assert body["data"] == {"cpu": 1}
        assert body["error"] is None
        assert datetime.fromisoformat(body["timestamp"]) <= datetime.now(
            datetime.fromisoformat(body["timestamp"]).tzinfo
        )

    def test_failure_envelope_on_fetch_error(
        self, client: TestClient, session: Session, monkeypatch
    ):
        """A failing fetch must return HTTP 200 with {success: false, error}."""
        feed = FeedDefinition(
            type="http_json",
            name="JSON Feed",
            config_json='{"url": "https://example.com/data"}',
        )
        session.add(feed)
        session.commit()

        async def fake_fetch_data(self):
            raise RuntimeError("boom-upstream")

        monkeypatch.setattr(HttpJsonFeed, "fetch_data", fake_fetch_data)

        response = client.post(f"/api/feeds/{feed.id}/test")

        assert response.status_code == 200
        body = response.json()
        assert body["success"] is False
        assert body["data"] is None
        assert body["error"] == "boom-upstream"
        assert datetime.fromisoformat(body["timestamp"]) <= datetime.now(
            datetime.fromisoformat(body["timestamp"]).tzinfo
        )
