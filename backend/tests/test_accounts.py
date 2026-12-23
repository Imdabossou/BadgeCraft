import pytest

import main
from models import User, engine
from sqlmodel import Session


def login(client, email, password="password1"):
    return client.post("/api/auth/login", json={"email": email, "password": password})


def test_email_case_does_not_matter(client):
    r = client.post("/api/auth/register", json={"email": " Ann@Example.com ", "name": "Ann", "password": "password1"})
    assert r.json()["user"]["email"] == "ann@example.com"
    assert login(client, "ANN@example.com").status_code == 200
    r = client.post("/api/auth/register", json={"email": "ann@EXAMPLE.com", "name": "Ann", "password": "password1"})
    assert r.status_code == 400


def test_old_accounts_that_differ_only_by_case_still_work(client):
    with Session(engine) as s:
        for email, pw in (("Bob@example.com", "password-A"), ("bob@example.com", "password-B")):
            s.add(User(email=email, name="Bob", hashed_password=main.hash_password(pw)))
        s.commit()
    assert login(client, "Bob@example.com", "password-A").status_code == 200
    assert login(client, "bob@example.com", "password-B").status_code == 200


@pytest.mark.parametrize("body", [
    {"email": "nope", "name": "A", "password": "password1"},
    {"email": "a@example.com", "name": "  ", "password": "password1"},
    {"email": "a@example.com", "name": "A", "password": "short"},
])
def test_bad_sign_ups_are_refused(client, body):
    assert client.post("/api/auth/register", json=body).status_code == 400


def test_password_guessing_is_limited_per_account(api):
    for _ in range(main.LOGIN_LIMIT):
        assert login(api.c, "owner@example.com", "wrong-one").status_code == 401
    assert login(api.c, "owner@example.com").status_code == 429
    assert login(api.c, "someone-else@example.com").status_code == 401


def google(client, monkeypatch, **guser):
    async def exchange(code):
        return {"sub": "g1", "email": "Gina@example.com", "email_verified": True, "name": "Gina", **guser}
    monkeypatch.setattr(main, "google_exchange_code", exchange)
    url = client.get("/api/auth/google").json()["url"]
    return url.split("state=")[1].split("&")[0]


def callback(client, state):
    return client.get("/api/auth/google/callback", params={"code": "c", "state": state}, follow_redirects=False).headers["location"]


@pytest.fixture
def https(client):
    client.base_url = "https://testserver"  # the state cookie is Secure
    return client


def test_google_sign_in(https, monkeypatch):
    state = google(https, monkeypatch)
    location = callback(https, state)
    assert location.startswith("/#token=")
    me = https.get("/api/auth/me", headers={"Authorization": "Bearer " + location.split("=", 1)[1]}).json()
    assert me["email"] == "gina@example.com"


def test_google_needs_the_browser_that_started_it(https, monkeypatch):
    state = google(https, monkeypatch)
    https.cookies.clear()
    assert callback(https, state) == "/?error=google_failed"


def test_google_does_not_take_over_or_share_a_password_account(https, monkeypatch):
    https.post("/api/auth/register", json={"email": "gina@example.com", "name": "Not Gina", "password": "password1"})
    assert callback(https, google(https, monkeypatch)) == "/?error=google_password_account"


def test_google_unverified_email_is_refused(https, monkeypatch):
    assert callback(https, google(https, monkeypatch, email_verified=False)) == "/?error=google_failed"


def test_invite_works_once(api):
    code = api.org_call("post", "/invites", json={"role": "member"})["code"]
    from conftest import Api
    Api(api.c, "one@example.com").call("post", f"/api/invites/{code}/accept")
    Api(api.c, "two@example.com").call("post", f"/api/invites/{code}/accept", status=404)
    assert len(api.org_call("get", "")["members"]) == 2


def test_failed_invite_email_still_gives_a_link(api, monkeypatch):
    import email_utils
    monkeypatch.setattr(email_utils, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(email_utils, "SMTP_PORT", 1)
    r = api.org_call("post", "/invites", json={"email": "x@example.com"})
    assert r["emailed"] is False and r["code"] in r["link"]


def test_invite_email_escapes_names(api, monkeypatch):
    import asyncio
    import email_utils
    sent = []

    async def send(msg, **kw):
        sent.append(msg)
    monkeypatch.setattr(email_utils, "SMTP_HOST", "mail.example.com")
    monkeypatch.setattr(email_utils.aiosmtplib, "send", send)
    assert asyncio.run(email_utils.send_invite_email("x@example.com", "A\nB <b>", "<script>", "code"))
    html = sent[0].get_payload()[0].get_payload(decode=True).decode()
    assert "<script>" not in html and "\n" not in sent[0]["Subject"]


def test_members_cannot_use_admin_routes(api):
    staff = api.join()
    staff.ev("patch", json={"name": "x"}, status=403)
    staff.ev("delete", status=403)
    staff.ev("post", "/attendees/import", json={"rows": []}, status=403)
    staff.org_call("patch", "", json={"eventbrite_token": "x"}, status=403)


def test_other_organisations_are_out_of_reach(api):
    from conftest import Api
    a = api.ev("post", "/attendees", json={"data": {"first_name": "A", "last_name": "B"}})
    other = Api(api.c, "other@example.com").setup()
    other.call("get", f"/api/orgs/{api.org}/events", status=403)
    other.org_call("patch", f"/attendees/{a['id']}", json={"data": {"first_name": "x"}}, status=404)
    other.org_call("patch", f"/attendees/{a['id']}/status", json={"printed": True}, status=404)
