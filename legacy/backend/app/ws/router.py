"""
WebSocket router for dashboard streaming.
"""

import json
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect, status
from sqlalchemy.orm.exc import ObjectDeletedError

from app.api.deps import SessionDep
from app.api.routes.dashboards import collect_feed_ids
from app.hub.hub import DataHub
from app.models import Dashboard

logger = logging.getLogger(__name__)

_hub: DataHub | None = None


def set_hub(hub: DataHub) -> None:
    """Set the global DataHub instance."""
    global _hub
    _hub = hub


def get_hub() -> DataHub:
    """Get the global DataHub instance."""
    if _hub is None:
        raise RuntimeError("DataHub not initialized")
    return _hub


router = APIRouter()


@router.websocket("/ws/dashboards/{dashboard_id}")
async def websocket_dashboard(
    websocket: WebSocket,
    dashboard_id: UUID,
    session: SessionDep,
    hub: DataHub = Depends(get_hub),
) -> None:
    """Stream real-time updates for one dashboard."""
    try:
        dashboard = session.get(Dashboard, dashboard_id)
        if not dashboard:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return

        await websocket.accept()
        # The handshake yields: deletion may have committed while accept waited.
        # Re-read before registering or sending any cached feed state.
        session.expire_all()
        try:
            dashboard = session.get(Dashboard, dashboard_id)
        except ObjectDeletedError:
            dashboard = None
        if not dashboard:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
        feed_ids: set[UUID] = collect_feed_ids(dashboard.panels)
        # End the read so an idle dashboard does not keep a pooled connection.
        session.rollback()
        await hub.register_connection(dashboard_id, websocket, feed_ids)

        logger.info(
            f"WebSocket connected for dashboard {dashboard_id} with {len(feed_ids)} feeds"
        )

        try:
            while True:
                data = await websocket.receive_text()
                try:
                    message = json.loads(data)
                    if not isinstance(message, dict) or not isinstance(
                        message.get("type"), str
                    ):
                        logger.warning(f"Invalid message from client: {data}")
                        continue
                    if message.get("type") == "ping":
                        try:
                            session.expire_all()
                            try:
                                current = session.get(Dashboard, dashboard_id)
                            except ObjectDeletedError:
                                current = None
                            if current is None:
                                await hub.disconnect_dashboard(dashboard_id)
                                return
                            current_feed_ids = collect_feed_ids(current.panels)
                            session.rollback()
                            await hub.refresh_dashboard_feeds(
                                dashboard_id, websocket, current_feed_ids
                            )
                        except Exception:
                            logger.exception(
                                f"Failed to refresh feeds for dashboard {dashboard_id}"
                            )
                        await websocket.send_text(json.dumps({"type": "pong"}))
                except json.JSONDecodeError:
                    logger.warning(f"Invalid JSON from client: {data}")
        except WebSocketDisconnect:
            logger.info(f"WebSocket disconnected for dashboard {dashboard_id}")

    except Exception as exc:
        logger.error(
            f"WebSocket error for dashboard {dashboard_id}: {exc}", exc_info=True
        )
    finally:
        await hub.unregister_connection(dashboard_id, websocket)
