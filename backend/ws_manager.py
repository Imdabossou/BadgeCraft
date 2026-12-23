import asyncio
import json
from collections import defaultdict
from fastapi import WebSocket

SEND_TIMEOUT = 5  # seconds before a stalled desk is dropped (it reconnects and catches up)


class ConnectionManager:
    """Manages WebSocket connections grouped by (org_id, event_id)."""

    def __init__(self):
        # key: (org_id, event_id) → list of websockets
        self.rooms: dict[tuple, list[WebSocket]] = defaultdict(list)

    async def connect(self, websocket: WebSocket, org_id: int, event_id: str):
        await websocket.accept()
        self.rooms[(org_id, event_id)].append(websocket)

    def disconnect(self, websocket: WebSocket, org_id: int, event_id: str):
        room = self.rooms.get((org_id, event_id), [])
        if websocket in room:
            room.remove(websocket)
        if not room:
            self.rooms.pop((org_id, event_id), None)

    async def broadcast(self, org_id: int, event_id: str, message: dict):
        """Send a message to every connection in a room."""
        text = json.dumps(message)

        async def send(ws: WebSocket):
            try:
                await asyncio.wait_for(ws.send_text(text), SEND_TIMEOUT)
            except Exception:
                self.disconnect(ws, org_id, event_id)
                try:
                    await asyncio.wait_for(ws.close(), 1)
                except Exception:
                    pass  # already gone

        # A copy, because desks come and go while we wait. All at once, so one tablet
        # with bad Wi-Fi can't hold up the others or the request that triggered this.
        await asyncio.gather(*(send(ws) for ws in list(self.rooms.get((org_id, event_id), []))))

    async def broadcast_org(self, org_id: int, message: dict):
        """Send a message to every desk in an organisation, whichever event it has open."""
        events = [event_id for (org, event_id) in list(self.rooms) if org == org_id]
        await asyncio.gather(*(self.broadcast(org_id, event_id, message) for event_id in events))

    def room_size(self, org_id: int, event_id: str) -> int:
        return len(self.rooms.get((org_id, event_id), []))


manager = ConnectionManager()
