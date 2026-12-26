"""The staff and admin dashboards show the database's own counts, for the documents each person may see."""
from staff_fixtures import docs, level_one_done, users  # noqa: F401
from test_review import open_schema_to_roles  # noqa: F401  (autouse: lets the API roles see the test schema)
from test_review import api, fails
from psycopg.errors import InsufficientPrivilege


def expected_counts(conn):
    """The same four counts, worked out with plain SQL rather than the dashboard function."""
    ready = conn.execute(
        "select count(*) from catalog c where not exists (select 1 from generate_series(1, c.page_count) g(p) "
        "where not exists (select 1 from page_extractions e where e.catalog_id = c.catalog_id and e.page = g.p "
        "and e.status in ('ok', 'error')))").fetchone()[0]
    r1_pending = conn.execute(
        "select count(*) from catalog c left join review r on r.catalog_id = c.catalog_id where r.level_1_at is null "
        "and not exists (select 1 from generate_series(1, c.page_count) g(p) where not exists "
        "(select 1 from page_extractions e where e.catalog_id = c.catalog_id and e.page = g.p and e.status in ('ok', 'error')))"
    ).fetchone()[0]
    r2_pending = conn.execute("select count(*) from review where level_1_at is not null and level_2_at is null").fetchone()[0]
    r2_done = conn.execute("select count(*) from review where level_2_at is not null").fetchone()[0]
    return {"extraction_completed": ready, "review1_pending": r1_pending,
            "review2_pending": r2_pending, "review2_completed": r2_done}


def test_staff_dashboard_counts_only_their_own_uploads(conn, users, docs):
    s1 = api(conn, users["s1"], "rv_staff_dashboard")
    assert s1["counts"] == {"extraction_completed": 1, "review1_pending": 1, "review1_completed": 0}
    by_name = {d["catalog_name"]: d for d in s1["documents"]}
    assert set(by_name) == {"Alpha", "Beta"}                     # Gamma is s2's upload
    assert by_name["Alpha"]["state"] == "level_1_open" and by_name["Alpha"]["action"] == "claim"
    assert by_name["Beta"]["state"] == "not_ready" and by_name["Beta"]["action"] is None
    s2 = api(conn, users["s2"], "rv_staff_dashboard")
    assert s2["counts"] == {"extraction_completed": 1, "review1_pending": 1, "review1_completed": 0}
    assert [d["catalog_name"] for d in s2["documents"]] == ["Gamma"]


def test_staff_counts_move_when_review_one_is_finished(conn, users, docs):
    level_one_done(conn, users, docs["gamma"])
    s2 = api(conn, users["s2"], "rv_staff_dashboard")
    assert s2["counts"] == {"extraction_completed": 1, "review1_pending": 0, "review1_completed": 1}
    gamma = s2["documents"][0]
    assert gamma["state"] == "level_2_open" and gamma["action"] == "blocked"
    assert "not been assigned" in gamma["blocked_reason"]        # Level 2 needs an admin's assignment first


def test_admin_dashboard_matches_the_database_counts(conn, users, docs):
    level_one_done(conn, users, docs["gamma"])
    admin = api(conn, users["admin"], "admin_dashboard")
    assert admin["counts"] == expected_counts(conn)
    assert admin["counts"] == {"extraction_completed": 2, "review1_pending": 1,
                               "review2_pending": 1, "review2_completed": 0}
    by_name = {d["catalog_name"]: d for d in admin["documents"]}
    assert by_name["Alpha"]["uploader"] == "s1@t.example"
    assert by_name["Beta"]["uploader"] == "s1@t.example"
    assert by_name["Gamma"]["uploader"] == "s2@t.example"
    assert by_name["Gamma"]["review2_pending"] is True and by_name["Alpha"]["review2_pending"] is False


def test_admin_dashboard_is_for_admins_only(conn, users, docs):
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s1"], "admin_dashboard")


def test_document_detail_shows_uploader_reviewers_times_shares_and_history(conn, users, docs):
    level_one_done(conn, users, docs["gamma"])
    detail = api(conn, users["admin"], "admin_document_detail", docs["gamma"])
    assert detail["uploader"]["email"] == "s2@t.example"
    assert detail["level_1"]["reviewer"] == "r@t.example"
    assert detail["level_1"]["started_at"] and detail["level_1"]["finished_at"]
    assert detail["level_2"] is None and detail["level_2_assigned_to"] is None
    assert [s["email"] for s in detail["shares"]] == ["r@t.example"]
    assert [h["action"] for h in detail["history"]] == ["share", "claim", "finish"]
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s2"], "admin_document_detail", docs["gamma"])
