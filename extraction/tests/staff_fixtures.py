"""Shared fixtures for the staff and admin tests: people, and documents with an uploader.

A document is a catalogue. Its uploader is recorded on the batch submission that extracted it, as the
pipeline does (the pipeline creates the batch; the web app's uploads record who asked for it)."""
from __future__ import annotations

import uuid

import pytest

from test_review import add_catalog, api, view_all  # noqa: F401  (re-exported for the test modules)


@pytest.fixture
def users(conn):
    ids = {}
    for name, role, active in [("admin", "admin", True), ("s1", "reviewer", True), ("s2", "reviewer", True),
                               ("r", "reviewer", True), ("gone", "reviewer", False)]:
        ids[name] = uuid.uuid4()
        conn.execute("insert into auth.users (id, email) values (%s, %s)", (ids[name], f"{name}-{ids[name].hex[:8]}@t.example"))
        conn.execute("insert into app_user (user_id, email, role, active) values (%s, %s, %s, %s)",
                     (ids[name], f"{name}@t.example", role, active))
    yield ids
    conn.execute("delete from document_share")
    conn.execute("delete from review_edit")
    conn.execute("delete from review_page_seen")
    conn.execute("delete from review")
    conn.execute("update batch_submissions set uploaded_by = null")   # the next test truncates them
    conn.execute("delete from auth.users where id = any(%s)", (list(ids.values()),))


def make_doc(conn, name, pages, statuses, uploader=None):
    """A catalogue with one page extraction per page, uploaded by `uploader` (or by nobody)."""
    cid, _ = add_catalog(conn, name, pages, statuses)
    if uploader is not None:
        sub = conn.execute(
            "insert into batch_submissions (state, anthropic_batch_id, uploaded_by) "
            "values ('completed', %s, %s) returning submission_id",
            (uuid.uuid4().hex, uploader)).fetchone()[0]
        conn.execute("update page_extractions set submission_id = %s where catalog_id = %s", (sub, cid))
    return cid


@pytest.fixture
def docs(conn, users):
    """Alpha: uploaded by s1, ready. Beta: uploaded by s1, still extracting. Gamma: uploaded by s2, ready."""
    ok = {1: ("ok", "product"), 2: ("ok", "product"), 3: ("ok", "non_product"), 4: ("error", None)}
    return {
        "alpha": make_doc(conn, "Alpha", 4, ok, uploader=users["s1"]),
        "beta": make_doc(conn, "Beta", 4, {**ok, 2: ("submitted", None)}, uploader=users["s1"]),
        "gamma": make_doc(conn, "Gamma", 4, ok, uploader=users["s2"]),
    }


def level_one_done(conn, users, cid):
    """Share the document with r for review, then r finishes Level 1 (every page viewed)."""
    api(conn, users["admin"], "admin_share_document", cid, users["r"], "review")
    api(conn, users["r"], "rv_open", cid)
    view_all(conn, users["r"], cid, 1)
    api(conn, users["r"], "rv_finish", cid, 1)
