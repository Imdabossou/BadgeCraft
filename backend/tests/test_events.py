import csv
import io

import httpx
import pytest

import eventbrite
import main
from models import Attendee, engine
from sqlmodel import Session, select


def people(api):
    return api.ev("get", "/attendees")


def do_import(api, *rows, **kw):
    return api.ev("post", "/attendees/import", json={"rows": list(rows), **kw})


def row(first, last="X", email="office@example.com", **kw):
    return {"first_name": first, "last_name": last, "email": email, **kw}


def test_import_keeps_everyone_who_shares_an_email(api):
    team = [row("Ann"), row("Bob"), row("Cat")]
    assert do_import(api, *team) == {"added": 3, "updated": 0}
    # Importing the list again updates each person, whatever the order
    assert do_import(api, *[dict(r, company="Acme") for r in reversed(team)]) == {"added": 0, "updated": 3}
    assert {p["data"]["first_name"]: p["data"]["company"] for p in people(api)} == {"Ann": "Acme", "Bob": "Acme", "Cat": "Acme"}


def test_import_never_replaces_someone_else_with_the_same_email(api):
    do_import(api, row("Ann"))
    api.org_call("patch", f"/attendees/{people(api)[0]['id']}/status", json={"checked_in": True})
    assert do_import(api, row("Bob")) == {"added": 1, "updated": 0}
    assert [(p["data"]["first_name"], p["checked_in"]) for p in people(api)] == [("Ann", True), ("Bob", False)]


def test_import_matches_by_email_when_a_name_is_missing(api):
    do_import(api, {"email": "kate@example.com"})
    assert do_import(api, row("Kate", email="KATE@example.com")) == {"added": 0, "updated": 1}


def test_csv_export_copes_with_values_from_early_versions(api):
    do_import(api, row("Ann"))
    with Session(engine) as s:
        a = s.exec(select(Attendee)).one()
        a.data = '{"first_name": "Ann", "order_id": 12345, "company": null}'
        s.add(a)
        s.commit()
    r = api.c.get(f"/api/orgs/{api.org}/events/{api.event}/attendees.csv", headers=api.h)
    assert r.status_code == 200 and "12345" in r.text and "None" not in r.text


def test_import_keeps_check_in_status(api):
    do_import(api, row("Ann"))
    api.org_call("patch", f"/attendees/{people(api)[0]['id']}/status", json={"checked_in": True})
    do_import(api, row("Ann", company="New"))
    assert people(api)[0]["checked_in"] and people(api)[0]["data"]["company"] == "New"


def test_form_fields_always_get_their_own_key(api):
    fields = [{"label": "Notes"}, {"label": "Notes"}, {"label": "会社"}, {"label": " "}]
    ev = api.ev("patch", json={"fields": fields})
    assert [f["key"] for f in ev["fields"]] == ["notes", "notes_2", "field_3"]
    assert api.ev("patch", json={"fields": ev["fields"]})["fields"] == ev["fields"]


def test_deleting_a_design_unlinks_it(api):
    a, b = (api.org_call("post", "/designs", json={"name": n, "design_json": "{}"})["id"] for n in "ab")
    api.ev("patch", json={"design_id": a, "design_rules": {"field": "type", "rules": {"Staff": a, "Speaker": b}}})
    api.org_call("delete", f"/designs/{a}")
    ev = api.ev("get")
    assert ev["design_id"] is None and ev["design_rules"]["rules"] == {"Speaker": b}
    api.org_call("delete", f"/designs/{b}")
    assert api.ev("get")["design_rules"] is None


def test_csv_export_is_safe_to_open_in_a_spreadsheet(api):
    do_import(api, row("=1+1", "@x", "+44 20 7946 0000"), row("-2+3", "Smith-Jones", "a@example.com"))
    text = api.c.get(f"/api/orgs/{api.org}/events/{api.event}/attendees.csv", headers=api.h).text
    rows = list(csv.DictReader(io.StringIO(text.lstrip("\ufeff"))))
    assert [(r["first_name"], r["last_name"], r["email"]) for r in rows] == [
        ("'=1+1", "'@x", "+44 20 7946 0000"), ("'-2+3", "Smith-Jones", "a@example.com")]
    assert "job_title" in rows[0] and "barcode" not in rows[0]


def test_editing_a_name_updates_the_full_name(api):
    do_import(api, row("Jon", "Smith", name="Jon Smith"))
    a = people(api)[0]
    a = api.org_call("patch", f"/attendees/{a['id']}", json={"data": {**a["data"], "first_name": "John"}})
    assert a["data"]["name"] == "John Smith"


def test_public_registration(api):
    code = api.ev("patch", json={"registration_open": True})["public_code"]
    url = f"/api/public/events/{code}/register"
    data = {"first_name": "Ann", "last_name": "Lee", "email": "ann@example.com", "sneaky": "x"}
    assert api.c.post(url, json={"data": data, "kiosk": True}).status_code == 200
    a = people(api)[0]
    assert a["checked_in"] and "sneaky" not in a["data"]
    assert api.c.post(url, json={"data": data}).status_code == 409
    assert api.c.post(url, json={"data": {"first_name": "Ann"}}).status_code == 400
    api.ev("patch", json={"registration_open": False})
    assert api.c.post(url, json={"data": data}).status_code == 404


def test_registration_limit(api, monkeypatch):
    monkeypatch.setattr(main, "REGISTRATION_LIMIT", 2)
    code = api.ev("patch", json={"registration_open": True})["public_code"]

    def go(i, ip):
        return api.c.post(f"/api/public/events/{code}/register", headers={"X-Real-IP": ip},
                          json={"data": row("A", email=f"{i}@example.com")}).status_code
    assert [go(1, "1.1.1.1"), go(2, "1.1.1.1"), go(3, "1.1.1.1"), go(4, "2.2.2.2")] == [200, 200, 429, 200]


# ── Live updates ─────────────────────────────────────────────────────────────

def ws(api, token=None):
    return api.c.websocket_connect(f"/ws/{api.org}/{api.event}?token={token or api.token}")


def test_other_desks_hear_about_check_ins_and_design_changes(api):
    a = api.ev("post", "/attendees", json={"data": row("Ann")})
    d = api.org_call("post", "/designs", json={"name": "d", "design_json": "{}"})["id"]
    with ws(api) as sock:
        assert sock.receive_json() == {"type": "presence", "users_online": 1}
        api.org_call("patch", f"/attendees/{a['id']}/status", json={"checked_in": True})
        assert sock.receive_json()["attendee"]["checked_in"] is True
        api.org_call("patch", f"/designs/{d}", json={"design_json": "{}"})
        assert sock.receive_json() == {"type": "design", "id": d}
        api.org_call("delete", f"/designs/{d}")
        assert sock.receive_json() == {"type": "design_deleted", "id": d}


def test_socket_refusal_carries_a_code(api):
    from starlette.websockets import WebSocketDisconnect
    with ws(api, token="bad") as sock:
        with pytest.raises(WebSocketDisconnect) as e:
            sock.receive_json()
    assert e.value.code == 4003


# ── Eventbrite ───────────────────────────────────────────────────────────────

@pytest.fixture
def eb(api, monkeypatch):
    """A pretend Eventbrite with one event; tests edit `attendees`."""
    attendees = [{
        "id": "1", "order_id": "9", "barcodes": [{"barcode": None}], "ticket_class_name": "Guest",
        "profile": {"first_name": "Jon", "last_name": "Smith", "name": "Jon Smith", "email": "jon@example.com"},
        "answers": [{"question": "会社", "answer": "one"}, {"question": "役職", "answer": "two"}],
    }]

    def handle(request):
        if request.url.path.endswith("/attendees/"):
            return httpx.Response(200, json={"attendees": attendees, "pagination": {}})
        return httpx.Response(200, json={"id": "55", "name": {"text": "EB Expo"}})
    real = httpx.AsyncClient
    monkeypatch.setattr(eventbrite.httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(handle), **kw))
    api.org_call("patch", "", json={"eventbrite_token": "t"})
    api.org_call("post", "/eventbrite/import", json={"eventbrite_event_id": "55"})
    api.event = "55"
    return attendees


def test_sync_keeps_check_ins_and_desk_corrections(api, eb):
    a = people(api)[0]
    assert a["data"]["barcode"] == "" and "one" in a["data"].values() and "two" in a["data"].values()
    api.org_call("patch", f"/attendees/{a['id']}/status", json={"checked_in": True})
    api.org_call("patch", f"/attendees/{a['id']}", json={"data": {**a["data"], "first_name": "John"}})
    eb[0]["profile"]["company"] = "Acme"
    eb[0]["cancelled"] = True
    assert api.ev("post", "/sync")["sync"] == {"total": 1, "added": 0, "updated": 1, "cancelled": 1}
    a = people(api)[0]
    assert (a["data"]["first_name"], a["data"]["name"], a["data"]["company"]) == ("John", "John Smith", "Acme")
    assert a["checked_in"] and a["cancelled"]


def test_importing_the_same_event_twice_keeps_one(api, eb):
    api.org_call("post", "/eventbrite/import", json={"eventbrite_event_id": "55"})
    assert [e["event_id"] for e in api.org_call("get", "/events")].count("55") == 1
    assert len(people(api)) == 1
