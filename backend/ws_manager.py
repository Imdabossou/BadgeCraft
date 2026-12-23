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

    async def connect(self, websocket: WebSocket, org_id: int, event_id: str, user_id: int):
        await websocket.accept()
        websocket.state.user_id = user_id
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

    async def close_user(self, user_id: int, org_id: int | None = None):
        """Cut someone's live updates, in one organisation or everywhere."""
        # Listed before closing any, so a desk that comes straight back isn't cut off again
        found = [(ws, org, event_id) for (org, event_id), room in self.rooms.items() for ws in room
                 if ws.state.user_id == user_id and org_id in (None, org)]

        async def close(ws: WebSocket, org: int, event_id: str):
            self.disconnect(ws, org, event_id)
            try:
                await asyncio.wait_for(ws.close(code=4003), 1)
            except Exception:
                pass  # already gone

        await asyncio.gather(*(close(*f) for f in found))

    def room_size(self, org_id: int, event_id: str) -> int:
        return len(self.rooms.get((org_id, event_id), []))


manager = ConnectionManager()
