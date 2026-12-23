import os
import sys
import tempfile
from pathlib import Path

# Set before the app is imported, because it reads these at import time
_dir = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{_dir.name}/test.db"
os.environ["SECRET_KEY"] = "test-key-" + "x" * 40
os.environ["GOOGLE_CLIENT_ID"] = "test-client"
os.environ["BASE_URL"] = "https://badges.example.com"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402

import main  # noqa: E402
from models import engine  # noqa: E402


class Api:
    """A signed-in user with an organisation and an event."""

    def __init__(self, client, email="owner@example.com"):
        self.c = client
        r = client.post("/api/auth/register", json={"email": email, "name": "Olive Owner", "password": "password1"})
        self.token = r.json()["token"]
        self.h = {"Authorization": f"Bearer {self.token}"}

    def setup(self):
        self.org = self.call("post", "/api/orgs", json={"name": "Acme"})["id"]
        self.event = self.org_call("post", "/events", json={"name": "Expo"})["event_id"]
        return self

    def call(self, method, path, status=200, **kw):
        r = self.c.request(method, path, headers=self.h, **kw)
        assert r.status_code == status, r.text
        return r.json()

    def org_call(self, method, path, status=200, **kw):
        return self.call(method, f"/api/orgs/{self.org}{path}", status, **kw)

    def ev(self, method, path="", status=200, **kw):
        return self.org_call(method, f"/events/{self.event}{path}", status, **kw)

    def join(self, role="member", email="staff@example.com"):
        code = self.org_call("post", "/invites", json={"role": role})["code"]
        other = Api(self.c, email)
        other.call("post", f"/api/invites/{code}/accept")
        other.org, other.event = self.org, self.event
        return other


@pytest.fixture
def client():
    SQLModel.metadata.drop_all(engine)
    main._hits.clear()
    with TestClient(main.app) as c:
        yield c


@pytest.fixture
def api(client):
    return Api(client).setup()
