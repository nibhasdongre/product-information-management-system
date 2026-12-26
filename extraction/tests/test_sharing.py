"""Who may see, review, take over, assign, share and delete a document, and that each of those is logged."""
from psycopg.errors import InsufficientPrivilege

from staff_fixtures import docs, level_one_done, users  # noqa: F401
from test_review import open_schema_to_roles  # noqa: F401  (autouse: lets the API roles see the test schema)
from test_review import api, as_user, fails

VIEW_ONLY = "You can view this document but not review it"


def names(conn, who):
    return sorted(c["catalog_name"] for c in api(conn, who, "rv_list_catalogs"))


def logs(conn, action):
    return conn.execute("select count(*) from review_log where action = %s", (action,)).fetchone()[0]


def test_staff_see_only_their_own_uploads_and_shared_documents(conn, users, docs):
    assert names(conn, users["s1"]) == ["Alpha", "Beta"]
    assert names(conn, users["s2"]) == ["Gamma"]
    assert names(conn, users["r"]) == []
    assert names(conn, users["admin"]) == ["Alpha", "Beta", "Gamma"]


def test_a_document_you_cannot_see_cannot_be_opened_or_read(conn, users, docs):
    with fails("do not have access to this catalogue", InsufficientPrivilege):
        api(conn, users["s2"], "rv_open", docs["alpha"])
    with fails("do not have access to this catalogue", InsufficientPrivilege):
        api(conn, users["s2"], "rv_progress", docs["alpha"], 1)
    with fails("do not have access to this catalogue", InsufficientPrivilege):
        api(conn, users["s2"], "rv_get_page", docs["alpha"], 1, 1)


def test_a_view_share_lets_you_see_but_not_review(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s1"], "view")
    listed = {c["catalog_name"]: c for c in api(conn, users["s1"], "rv_list_catalogs")}["Gamma"]
    assert listed["can_open"] is False and listed["blocked_reason"] == VIEW_ONLY
    with fails(VIEW_ONLY):
        api(conn, users["s1"], "rv_open", docs["gamma"])


def test_a_review_share_can_take_over_a_level_and_the_takeover_is_logged(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["r"], "review")
    api(conn, users["r"], "rv_open", docs["gamma"])
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s1"], "review")
    assert api(conn, users["s1"], "rv_open", docs["gamma"])["level"] == 1
    row = conn.execute("select user_id, detail from review_log where action = 'takeover'").fetchone()
    assert row[0] == users["s1"] and row[1]["held_by"] == str(users["r"])
    with fails("have not opened level 1", InsufficientPrivilege):
        api(conn, users["r"], "rv_get_page", docs["gamma"], 1, 1)   # the person taken over has lost the level


def test_a_view_share_cannot_take_over(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["r"], "review")
    api(conn, users["r"], "rv_open", docs["gamma"])
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s1"], "view")
    with fails("Level 1 is being done by another reviewer"):
        api(conn, users["s1"], "rv_open", docs["gamma"])
    assert logs(conn, "takeover") == 0


def test_only_admins_can_share_unshare_assign_or_delete(conn, users, docs):
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s2"], "admin_share_document", docs["gamma"], users["s1"], "review")
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s2"], "admin_unshare_document", docs["gamma"], users["s2"])
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s1"], "admin_delete_document", docs["beta"])
    level_one_done(conn, users, docs["gamma"])
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s2"], "admin_assign_level2", docs["gamma"], users["s2"])
    assert conn.execute("select count(*) from catalog").fetchone()[0] == 3


def test_level_2_is_claimed_only_by_the_assignee_or_an_admin(conn, users, docs):
    level_one_done(conn, users, docs["gamma"])                         # r finished Level 1
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s1"], "review")
    with fails("Level 2 has not been assigned yet"):
        api(conn, users["s1"], "rv_open", docs["gamma"])
    api(conn, users["admin"], "admin_assign_level2", docs["gamma"], users["s1"])
    with fails("different person than Level 1"):
        api(conn, users["r"], "rv_open", docs["gamma"])
    with fails("Level 2 is assigned to another reviewer"):
        api(conn, users["s2"], "rv_open", docs["gamma"])                 # s2 uploaded Gamma, but is not the assignee
    assert api(conn, users["s1"], "rv_open", docs["gamma"])["level"] == 2
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s2"], "review")
    with fails("Level 2 is being done by another reviewer"):
        api(conn, users["s2"], "rv_open", docs["gamma"])                 # shared, but not the assignee
    assert logs(conn, "assign_level2") == 1


def test_unsharing_takes_the_document_away_mid_review(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["alpha"], users["r"], "review")
    api(conn, users["r"], "rv_open", docs["alpha"])
    api(conn, users["admin"], "admin_unshare_document", docs["alpha"], users["r"])
    with fails("do not have access to this catalogue", InsufficientPrivilege):
        api(conn, users["r"], "rv_get_page", docs["alpha"], 1, 1)
    assert logs(conn, "unshare") == 1 and logs(conn, "share") == 1


def test_admin_delete_removes_the_document_and_keeps_the_log(conn, users, docs):
    with fails("extraction is still running"):
        api(conn, users["admin"], "admin_delete_document", docs["beta"])   # Beta has a page still submitted
    api(conn, users["admin"], "admin_delete_document", docs["alpha"])
    assert conn.execute("select count(*) from catalog where catalog_id = %s", (docs["alpha"],)).fetchone()[0] == 0
    assert conn.execute("select count(*) from page_extractions where catalog_id = %s", (docs["alpha"],)).fetchone()[0] == 0
    row = conn.execute("select catalog_id, detail from review_log where action = 'delete_document'").fetchone()
    assert row[0] == docs["alpha"] and row[1]["catalog_name"] == "Alpha" and row[1]["uploader"] == "s1@t.example"
    assert names(conn, users["s1"]) == ["Beta"]


def test_deactivated_staff_are_blocked_everywhere(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["s1"], "review")
    api(conn, users["admin"], "admin_set_user", users["s2"], "reviewer", False)
    with fails("not an active user", InsufficientPrivilege):
        api(conn, users["s2"], "rv_staff_dashboard")
    with fails("not an active user", InsufficientPrivilege):
        api(conn, users["s2"], "rv_list_catalogs")
    with fails("not an active user", InsufficientPrivilege):
        api(conn, users["s2"], "rv_open", docs["gamma"])
    assert "Gamma" in names(conn, users["admin"])                     # the record is kept, not deleted


def test_staff_changes_are_logged_and_visible_per_person(conn, users, docs):
    api(conn, users["admin"], "admin_set_user", users["s2"], "admin", True)
    api(conn, users["admin"], "admin_set_user", users["s2"], "reviewer", False)
    own = api(conn, users["admin"], "admin_user_logs", users["admin"])
    changes = [e for e in own if e["action"] == "set_user"]
    assert len(changes) == 2 and changes[0]["detail"]["after"] == {"role": "reviewer", "active": False}
    with fails("admin only", InsufficientPrivilege):
        api(conn, users["s1"], "admin_user_logs", users["admin"])


def test_document_shares_are_locked_down(conn, users, docs):
    api(conn, users["admin"], "admin_share_document", docs["gamma"], users["r"], "review")
    assert conn.execute("select relrowsecurity from pg_class where oid = 'document_share'::regclass").fetchone()[0]
    assert conn.execute("select count(*) from pg_policies where tablename = 'document_share'").fetchone()[0] == 0
    with as_user(conn, users["r"]):
        try:
            seen = conn.execute("select count(*) from document_share").fetchone()[0]
        except InsufficientPrivilege:
            seen = 0
    assert seen == 0
