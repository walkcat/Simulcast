import itertools
import json


class Hub:
    def __init__(self):
        self.clients: set = set()
        self.monitors: set = set()
        self.ids = itertools.count(1)

    def new_id(self) -> str:
        return f"u{next(self.ids)}"

    async def broadcast(self, ev: dict, owner=None):
        data = json.dumps(ev, ensure_ascii=False)
        recipients = self.monitors | ({owner} if owner is not None else self.clients)
        for ws in recipients:
            try:
                await ws.send_text(data)
            except Exception:
                self.clients.discard(ws)
                self.monitors.discard(ws)
