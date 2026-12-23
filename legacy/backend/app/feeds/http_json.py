"""
HTTP JSON feed for polling JSON endpoints on this computer, or on hosts the settings allow.
"""

import asyncio
import socket
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
from typing import Any, Dict

import httpx

from app.core.config import settings

from .base import BaseFeed

IPV6_GLOBAL_UNICAST = ip_network("2000::/3")


def _is_public(address: IPv4Address | IPv6Address) -> bool:
    """True for an ordinary internet address. IPv6 forms that carry an IPv4 address inside are not."""
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    return isinstance(address, IPv4Address) or (
        address in IPV6_GLOBAL_UNICAST and address.sixtofour is None
    )


def _is_allowed(host: str, address: IPv4Address | IPv6Address) -> bool:
    """This computer always; a listed address or network always; a listed name only at public addresses."""
    if address.is_loopback:
        return True
    for entry in settings.http_feed_allowed_hosts:
        try:
            if address in ip_network(entry, strict=False):
                return True
        except ValueError:
            if host == entry and _is_public(address):
                return True
    return False


async def _allowed_addresses(url: httpx.URL, timeout: Any) -> list[str]:
    """Resolve the host once and keep the addresses the feed may connect to."""
    host = url.raw_host.decode("ascii").lower().rstrip(".")
    port = url.port or (443 if url.scheme == "https" else 80)
    lookup = asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    try:
        found = await asyncio.wait_for(lookup, httpx.Timeout(timeout).connect)
    except TimeoutError:
        raise ValueError(f"Looking up {host} took longer than the feed's timeout") from None
    allowed: list[str] = []
    for *_, sockaddr in found:
        address = ip_address(sockaddr[0])
        if isinstance(address, IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        if _is_allowed(host, address) and str(address) not in allowed:
            allowed.append(str(address))
    if not allowed:
        raise ValueError(
            f"{host} is neither localhost nor allowed by HTTP_FEED_ALLOWED_HOSTS. "
            "A private address must be listed itself, not only by name."
        )
    return allowed


class HttpJsonFeed(BaseFeed):
    """
    Feed that polls a JSON HTTP endpoint.

    Only this computer is reachable unless HTTP_FEED_ALLOWED_HOSTS lists the target.
    Redirects are never followed, so a permitted host cannot send the feed elsewhere.

    Config options:
        - url: HTTP(S) URL to fetch (required)
        - interval_sec: How often to fetch (default: 60)
        - method: HTTP method (default: GET)
        - headers: Optional headers dict (Host always comes from url)
        - timeout: Request timeout in seconds (default: 10)
    """

    async def fetch_data(self) -> Dict[str, Any]:
        """
        Fetch data from HTTP endpoint.

        Returns:
            JSON response as dict
        """
        url = self.config.get("url")
        if not url:
            raise ValueError("url is required in config")

        response = await self._request(httpx.URL(url))
        response.raise_for_status()
        data = response.json()

        # Extract specific path if configured
        path = self.config.get("path")
        if path:
            # Simple dot notation path support (e.g., "data.metrics.cpu")
            parts = path.split(".")
            for part in parts:
                if not isinstance(data, dict) or part not in data:
                    return {
                        "status": "missing",
                        "error": f"JSON path not found: {path}",
                    }
                data = data[part]

        # Ensure we return a dict
        if not isinstance(data, dict):
            return {"value": data}

        return data

    async def _request(self, url: httpx.URL) -> httpx.Response:
        """Connect to the very address that was checked, so the name cannot change in between."""
        if url.scheme not in ("http", "https") or not url.host:
            raise ValueError("url must be an http or https address")
        timeout = self.config.get("timeout", 10)
        addresses = await _allowed_addresses(url, timeout)
        headers = httpx.Headers(self.config.get("headers", {}))
        headers["Host"] = url.netloc.decode("ascii")
        method = self.config.get("method", "GET").upper()
        # trust_env=False: a proxy from the environment would resolve and connect on its own.
        # The explicit context keeps SSL_CERT_FILE and SSL_CERT_DIR working for private authorities.
        async with httpx.AsyncClient(
            trust_env=False, follow_redirects=False, verify=httpx.create_ssl_context()
        ) as client:
            for index, address in enumerate(addresses):
                try:
                    response = await client.request(
                        method=method,
                        url=url.copy_with(host=address),
                        headers=headers,
                        timeout=timeout,
                        # The certificate is still checked against the name in the URL.
                        extensions={"sni_hostname": url.raw_host.decode("ascii")},
                    )
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if index == len(addresses) - 1:
                        raise
                    continue
                # Errors about this response should name the configured URL, not the address.
                response.request = httpx.Request(method, url)
                return response
        raise AssertionError("unreachable: _allowed_addresses never returns an empty list")
