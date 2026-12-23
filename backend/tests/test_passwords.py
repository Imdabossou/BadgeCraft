import pytest
from sqlmodel import Session
from starlette.websockets import WebSocketDisconnect

import auth
import email_utils
import main
import reset_password
from conftest import Api
from models import User, engine
from test_accounts import callback, google, https, login  # noqa: F401


@pytest.fixture
def outbox(monkeypatch):
    sent = []

    async def send(msg, **kw):
        sent.append(msg)
    monkeypatch.setattr(email_utils, "SMTP_HOST", "mail.example.com")
    monkeypatch.setattr(email_utils.aiosmtplib, "send", send)
    return sent


def reset_token(msg):
    html = msg.get_payload()[0].get_payload(decode=True).decode()
    return html.split("https://badges.example.com/#reset=")[1].split('"')[0]


def refused(client, path):
    with client.websocket_connect(path) as ws, pytest.raises(WebSocketDisconnect) as e:
        ws.receive_json()
    return e.value.code == 4003


def test_change_password_signs_out_everywhere_else(api):
    old = api.h
    r = api.call("post", "/api/auth/password", json={"current": "password1", "password": "password2"})
    assert api.c.get("/api/auth/me", headers=old).status_code == 401
    assert refused(api.c, f"/ws/{api.org}/{api.event}?token={api.token}")
    api.h = {"Authorization": f"Bearer {r['token']}"}
    api.ev("get")
    assert login(api.c, "owner@example.com").status_code == 401
    assert login(api.c, "owner@example.com", "password2").status_code == 200


def test_change_password_drops_open_connections(api):
    with api.c.websocket_connect(f"/ws/{api.org}/{api.event}?token={api.token}") as ws:
        assert ws.receive_json()["type"] == "presence"
        api.call("post", "/api/auth/password", json={"current": "password1", "password": "password2"})
        with pytest.raises(WebSocketDisconnect) as e:
            ws.receive_json()
        assert e.value.code == 4003


def test_removed_member_stops_getting_live_updates(api):
    staff = api.join()
    staff_id = staff.call("get", "/api/auth/me")["id"]
    with api.c.websocket_connect(f"/ws/{api.org}/{api.event}?token={staff.token}") as ws:
        assert ws.receive_json()["type"] == "presence"
        api.org_call("delete", f"/members/{staff_id}")
        with pytest.raises(WebSocketDisconnect) as e:
            ws.receive_json()
        assert e.value.code == 4003


def test_change_password_checks(api):
    path = "/api/auth/password"
    api.call("post", path, 400, json={"current": "password1", "password": "short"})
    for _ in range(main.LOGIN_LIMIT):
        api.call("post", path, 400, json={"current": "wrong-one", "password": "password2"})
    api.call("post", path, 429, json={"current": "password1", "password": "password2"})


def test_reset_by_email(api, outbox):
    assert api.c.post("/api/auth/forgot", json={"email": "OWNER@example.com"}).json() == {"ok": True}
    token = reset_token(outbox[0])
    assert outbox[0]["To"] == "owner@example.com"
    # Not a way to sign in by itself
    assert api.c.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    assert api.c.post("/api/auth/reset", json={"token": token, "password": "short"}).status_code == 400
    r = api.c.post("/api/auth/reset", json={"token": token, "password": "password2"})
    assert r.json()["user"]["email"] == "owner@example.com"
    assert api.c.get("/api/auth/me", headers=api.h).status_code == 401
    assert api.c.post("/api/auth/reset", json={"token": token, "password": "password3"}).status_code == 400


def test_sign_in_token_cannot_reset(api):
    assert api.c.post("/api/auth/reset", json={"token": api.token, "password": "password2"}).status_code == 400


def test_expired_reset_link(api, monkeypatch):
    monkeypatch.setattr(auth, "RESET_TOKEN_MINUTES", -1)
    with Session(engine) as s:
        token = auth.create_reset_token(s.get(User, 1))
    assert api.c.post("/api/auth/reset", json={"token": token, "password": "password2"}).status_code == 400


def test_forgot_does_not_reveal_accounts_or_flood(api, outbox):
    assert api.c.post("/api/auth/forgot", json={"email": "nobody@example.com"}).json() == {"ok": True}
    for _ in range(main.RESET_LIMIT + 2):
        assert api.c.post("/api/auth/forgot", json={"email": "owner@example.com"}).json() == {"ok": True}
    assert len(outbox) == main.RESET_LIMIT


def test_reset_without_email(api, monkeypatch):
    assert api.c.post("/api/auth/forgot", json={"email": "owner@example.com"}).status_code == 400
    out = reset_password.main(["Owner@example.com"])
    token = out.split("#reset=")[1].split()[0]
    assert api.c.post("/api/auth/reset", json={"token": token, "password": "password2"}).status_code == 200
    with pytest.raises(SystemExit):
        reset_password.main(["nobody@example.com"])
    monkeypatch.setattr(reset_password, "TEMPORARY_KEY", True)
    with pytest.raises(SystemExit):
        reset_password.main(["owner@example.com"])


def test_tokens_from_before_the_upgrade_still_work(api):
    old = auth._encode({"sub": "1", "org": None}, 60)
    assert api.c.get("/api/auth/me", headers={"Authorization": f"Bearer {old}"}).status_code == 200


# ── Sign-up turned off ──

def register(client, email, invite=None):
    return client.post("/api/auth/register", json={"email": email, "name": "N", "password": "password1", "invite": invite})


def test_first_account_can_always_sign_up(client, monkeypatch):
    monkeypatch.setattr(main, "ALLOW_SIGNUP", False)
    assert client.get("/api/auth/config").json()["signup"] is True
    assert register(client, "first@example.com").status_code == 200
    assert client.get("/api/auth/config").json()["signup"] is False
    assert register(client, "second@example.com").status_code == 403


def test_closed_sign_up_needs_an_unused_invite(api, monkeypatch):
    monkeypatch.setattr(main, "ALLOW_SIGNUP", False)
    code = api.org_call("post", "/invites", json={"role": "admin"})["code"]
    assert register(api.c, "a@example.com", "made-up").status_code == 404
    r = register(api.c, "a@example.com", code)
    assert register(api.c, "b@example.com", code).status_code == 404
    # The app accepts the invite after signing in, whether or not signing up used it
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    assert api.c.post(f"/api/invites/{code}/accept", headers=h).json()["role"] == "admin"
    assert [m["email"] for m in api.org_call("get", "")["members"]] == ["owner@example.com", "a@example.com"]


def test_closed_sign_up_applies_to_google(https, monkeypatch):  # noqa: F811
    api = Api(https).setup()
    monkeypatch.setattr(main, "ALLOW_SIGNUP", False)
    assert callback(https, google(https, monkeypatch)) == "/?error=invite_only"
    code = api.org_call("post", "/invites", json={"role": "member"})["code"]
    google(https, monkeypatch)
    state = https.get("/api/auth/google", params={"invite": code}).json()["url"].split("state=")[1].split("&")[0]
    assert callback(https, state).startswith("/#token=")
    assert len(api.org_call("get", "")["members"]) == 2
    # Having an account already, they can come back without one
    assert callback(https, google(https, monkeypatch)).startswith("/#token=")


def test_google_account_has_no_password_to_change(https, monkeypatch):  # noqa: F811
    token = callback(https, google(https, monkeypatch)).split("=", 1)[1]
    h = {"Authorization": f"Bearer {token}"}
    assert https.get("/api/auth/me", headers=h).json()["has_password"] is False
    assert https.post("/api/auth/password", headers=h, json={"current": "", "password": "password2"}).status_code == 400
