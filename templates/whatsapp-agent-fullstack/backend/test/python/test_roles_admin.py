"""roles-admin (create roles, edit their permissions) and the roles it creates.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import importlib.util
import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src" / "layer" / "python-common" / "python"))

from common import access  # noqa: E402

import test_admin_users as users_support  # noqa: E402


class GroupExists(Exception):
    pass


class NotFound(Exception):
    pass


class FakeTable:
    """The access-control table: put, get, update, delete and a scan."""

    def __init__(self):
        self.items = {}

    def put_item(self, Item):
        self.items[(Item["PK"], Item["SK"])] = dict(Item)

    def get_item(self, Key):
        item = self.items.get((Key["PK"], Key["SK"]))
        return {"Item": dict(item)} if item else {}

    def delete_item(self, Key):
        self.items.pop((Key["PK"], Key["SK"]), None)

    def update_item(self, Key, UpdateExpression, ExpressionAttributeValues, ExpressionAttributeNames=None):
        item = self.items[(Key["PK"], Key["SK"])]
        names = ExpressionAttributeNames or {}
        for part in UpdateExpression.removeprefix("SET ").split(", "):
            target, value = part.split(" = ")
            item[names.get(target, target)] = ExpressionAttributeValues[value]

    def scan(self, **kwargs):
        wanted = kwargs["ExpressionAttributeValues"][":meta"]
        return {"Items": [dict(item) for (_, sk), item in self.items.items() if sk == wanted]}


def load_roles_admin():
    for name in ("boto3", "botocore", "botocore.exceptions"):
        sys.modules.setdefault(name, types.ModuleType(name))
    sys.modules["botocore.exceptions"].ClientError = getattr(
        sys.modules["botocore.exceptions"], "ClientError", type("ClientError", (Exception,), {})
    )
    cognito = mock.MagicMock()
    cognito.exceptions.GroupExistsException = GroupExists
    cognito.exceptions.ResourceNotFoundException = NotFound
    cognito.list_users_in_group.return_value = {"Users": []}
    table = FakeTable()
    resource = mock.MagicMock()
    resource.Table.return_value = table
    with (
        mock.patch.object(sys.modules["boto3"], "client", mock.MagicMock(return_value=cognito), create=True),
        mock.patch.object(sys.modules["boto3"], "resource", mock.MagicMock(return_value=resource), create=True),
        mock.patch.dict(os.environ, {"USER_POOL_ID": "pool", "ACCESS_TABLE_NAME": "access"}),
    ):
        spec = importlib.util.spec_from_file_location(
            "roles_admin", ROOT / "src" / "lambda" / "access" / "roles-admin" / "index.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module, cognito, table


def call(module, method, resource, role="", body=None, groups="admin"):
    event = {
        "httpMethod": method,
        "resource": resource,
        "pathParameters": {"role": role} if role else None,
        "body": json.dumps(body) if body is not None else None,
        "requestContext": {"authorizer": {"username": "boss@example.com", "groups": groups}},
    }
    response = module.handler(event, None)
    parsed = json.loads(response["body"]) if response.get("body") else {}
    return response["statusCode"], parsed.get("data"), parsed


class RolesAdminTest(unittest.TestCase):
    def setUp(self):
        access.clear_cache()
        self.addCleanup(access.clear_cache)
        self.module, self.cognito, self.table = load_roles_admin()
        for target in (access, self.module.access):
            patcher = mock.patch.object(target, "_access_table", return_value=self.table)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_only_who_manages_access_gets_in(self):
        status, _, _ = call(self.module, "GET", "/admin/access", groups="supervisor")
        self.assertEqual(status, 403)

    def test_lists_the_roles_and_the_catalogs_without_the_developer_for_an_admin(self):
        status, data, _ = call(self.module, "GET", "/admin/access")
        self.assertEqual(status, 200)
        self.assertEqual([role["id"] for role in data["roles"]], ["admin"])
        self.assertIn("templates", [item["id"] for item in data["menu"]])
        self.assertIn("templates.manage", [item["id"] for item in data["actions"]])

    def test_a_developer_sees_the_developer_role_locked(self):
        _, data, _ = call(self.module, "GET", "/admin/access", groups="developer")
        developer = next(role for role in data["roles"] if role["id"] == "developer")
        self.assertTrue(developer["locked"])
        self.assertEqual(developer["permissions"]["menu"], [page for page in access.MENUS if page != "voice"])

    def test_the_voice_page_is_offered_only_where_voice_was_deployed(self):
        _, data, _ = call(self.module, "GET", "/admin/access")
        self.assertNotIn("voice", [item["id"] for item in data["menu"]])
        status, _, _ = call(
            self.module, "POST", "/admin/access/roles", body={"id": "vox", "name": "Vox", "menu": ["voice"]}, groups="developer"
        )
        self.assertEqual(status, 422)
        with mock.patch.object(self.module, "VOICE_ENABLED", True):
            _, data, _ = call(self.module, "GET", "/admin/access")
            self.assertIn("voice", [item["id"] for item in data["menu"]])
            status, _, _ = call(
                self.module, "POST", "/admin/access/roles", body={"id": "vox", "name": "Vox", "menu": ["voice"]}, groups="developer"
            )
            self.assertEqual(status, 201)

    def test_creates_a_role_as_a_group_with_its_permissions(self):
        status, data, _ = call(
            self.module,
            "POST",
            "/admin/access/roles",
            body={"id": "supervisor", "name": "Supervisor", "menu": ["whatsapp"], "actions": ["whatsapp.reply"]},
        )
        self.assertEqual(status, 201)
        self.assertEqual(data["permissions"], {"menu": ["whatsapp"], "actions": ["whatsapp.reply"]})
        self.cognito.create_group.assert_called_once()
        self.assertEqual(self.cognito.create_group.call_args.kwargs["GroupName"], "supervisor")
        self.assertTrue(access.has(["supervisor"], "whatsapp"))
        self.assertIn("supervisor", access.all_roles())
        self.assertEqual(access.role_label("supervisor")[0], "Supervisor")

    def test_rejects_bad_ids_and_duplicates(self):
        for bad in ("A", "has_underscore", "9lives", "x" * 40, "admin", "developer"):
            status, _, _ = call(self.module, "POST", "/admin/access/roles", body={"id": bad, "name": "X"})
            self.assertIn(status, (409, 422), bad)
        self.cognito.create_group.assert_not_called()

    def test_cannot_grant_what_the_editor_does_not_hold(self):
        status, _, parsed = call(
            self.module, "POST", "/admin/access/roles", body={"id": "wide", "name": "Wide", "menu": ["agent"]}
        )
        self.assertEqual(status, 403)
        self.assertEqual(parsed["error"]["code"] if "error" in parsed else parsed.get("code"), "PERMISSION_NOT_HELD")
        status, _, _ = call(
            self.module, "POST", "/admin/access/roles", body={"id": "wide", "name": "Wide", "menu": ["agent"]}, groups="developer"
        )
        self.assertEqual(status, 201)

    def test_updates_the_permissions_of_a_system_role_and_keeps_its_name(self):
        status, data, _ = call(
            self.module,
            "PUT",
            "/admin/access/roles/{role}",
            role="admin",
            body={"menu": ["access", "whatsapp", "templates"], "actions": ["access.manage", "templates.send"], "name": "Hacked"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["permissions"]["menu"], ["whatsapp", "templates", "access"])
        self.assertEqual(data["name"], access.ROLE_LABELS["admin"][0])
        stored = self.table.items[("ROLE#admin", "PERMS")]
        self.assertEqual(stored["updatedBy"], "boss@example.com")

    def test_an_edit_is_visible_to_the_permission_checks(self):
        call(self.module, "POST", "/admin/access/roles", body={"id": "supervisor", "name": "Supervisor", "menu": ["whatsapp"]})
        self.assertFalse(access.has(["supervisor"], "templates"))
        call(self.module, "PUT", "/admin/access/roles/{role}", role="supervisor", body={"menu": ["whatsapp", "templates"]})
        self.assertTrue(access.has(["supervisor"], "templates"))

    def test_the_developer_role_is_never_edited(self):
        status, _, _ = call(
            self.module, "PUT", "/admin/access/roles/{role}", role="developer", body={"menu": []}, groups="developer"
        )
        self.assertEqual(status, 409)

    def test_nobody_removes_the_roles_screen_from_their_own_role(self):
        status, _, _ = call(
            self.module, "PUT", "/admin/access/roles/{role}", role="admin", body={"menu": ["whatsapp", "templates"]}
        )
        self.assertEqual(status, 409)

    def test_malformed_ids_are_refused_and_unknown_page_ids_are_saved(self):
        call(self.module, "POST", "/admin/access/roles", body={"id": "supervisor", "name": "Supervisor"})
        for bad in (["Bad Id"], ["x"], "whatsapp", [1], ["a-b"]):
            status, _, _ = call(self.module, "PUT", "/admin/access/roles/{role}", role="supervisor", body={"menu": bad})
            self.assertEqual(status, 422, bad)
        status, _, _ = call(self.module, "PUT", "/admin/access/roles/{role}", role="supervisor", body={"actions": ["bogus"]})
        self.assertEqual(status, 422)
        status, data, _ = call(
            self.module, "PUT", "/admin/access/roles/{role}", role="supervisor", body={"menu": ["reports", "whatsapp"]}, groups="developer"
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["permissions"]["menu"], ["whatsapp", "reports"])
        self.assertEqual(self.table.items[("ROLE#supervisor", "PERMS")]["menu"], ["whatsapp", "reports"])
        status, data, _ = call(self.module, "PUT", "/admin/access/roles/{role}", role="supervisor", body={"actions": ["whatsapp.reply"]})
        self.assertEqual(data["permissions"]["menu"], ["whatsapp", "reports"])

    def test_a_role_can_start_as_a_copy_with_pages_the_catalog_does_not_know(self):
        status, data, _ = call(
            self.module,
            "POST",
            "/admin/access/roles",
            body={"id": "copy", "name": "Copy", "menu": ["whatsapp", "reports"], "actions": ["whatsapp.reply"]},
            groups="developer",
        )
        self.assertEqual(status, 201)
        self.assertEqual(data["permissions"]["menu"], ["whatsapp", "reports"])
        self.assertTrue(access.has(["copy"], "reports"))

    def test_deletes_only_a_custom_role_nobody_holds(self):
        call(self.module, "POST", "/admin/access/roles", body={"id": "temp", "name": "Temp"})
        self.cognito.list_users_in_group.return_value = {"Users": [{"Username": "ana"}]}
        status, _, _ = call(self.module, "DELETE", "/admin/access/roles/{role}", role="temp")
        self.assertEqual(status, 409)
        self.cognito.list_users_in_group.return_value = {"Users": []}
        status, _, _ = call(self.module, "DELETE", "/admin/access/roles/{role}", role="temp")
        self.assertEqual(status, 204)
        self.cognito.delete_group.assert_called_once()
        self.assertNotIn("temp", access.all_roles())
        self.assertNotIn(("ROLE#temp", "PERMS"), self.table.items)

    def test_system_roles_are_not_deleted(self):
        status, _, _ = call(self.module, "DELETE", "/admin/access/roles/{role}", role="admin")
        self.assertEqual(status, 409)
        status, _, _ = call(self.module, "DELETE", "/admin/access/roles/{role}", role="member")
        self.assertEqual(status, 404)

    def sync(self, ids, groups="admin"):
        return call(self.module, "POST", "/admin/access/pages", body={"ids": ids}, groups=groups)

    def test_sync_adds_new_pages_to_admin_only_and_is_idempotent(self):
        call(self.module, "POST", "/admin/access/roles", body={"id": "supervisor", "name": "Supervisor", "menu": ["whatsapp"]})
        status, data, _ = self.sync(["whatsapp", "reports", "billing_x"])
        self.assertEqual(status, 200)
        self.assertEqual(data, {"added": ["reports", "billing_x"]})
        self.assertEqual(self.table.items[("ROLE#admin", "PERMS")]["menu"][-2:], ["reports", "billing_x"])
        self.assertIn("dashboard", self.table.items[("ROLE#admin", "PERMS")]["menu"])
        self.assertEqual(self.table.items[("ROLE#supervisor", "PERMS")]["menu"], ["whatsapp"])
        self.assertEqual(self.table.items[("PAGES", "REGISTRY")]["ids"], ["billing_x", "reports", "whatsapp"])
        self.assertTrue(access.has(["admin"], "reports"))
        self.assertFalse(access.has(["supervisor"], "reports"))
        status, data, _ = self.sync(["whatsapp", "reports", "billing_x"])
        self.assertEqual((status, data), (200, {"added": []}))
        self.assertEqual(self.table.items[("ROLE#admin", "PERMS")]["menu"].count("reports"), 1)

    def test_sync_does_not_bring_back_a_page_an_admin_removed(self):
        self.sync(["reports"])
        stored = self.table.items[("ROLE#admin", "PERMS")]
        stored["menu"] = [item for item in stored["menu"] if item != "reports"]
        self.sync(["reports", "other_page"])
        self.assertNotIn("reports", self.table.items[("ROLE#admin", "PERMS")]["menu"])
        self.assertIn("other_page", self.table.items[("ROLE#admin", "PERMS")]["menu"])

    def test_sync_validates_its_ids_and_needs_access_manage(self):
        for bad in ("reports", ["Bad Id"], [3], ["a" * 41], ["x"] * 101, ["ok_page"] * 99 + ["Bad"]):
            status, _, _ = self.sync(bad)
            self.assertEqual(status, 422, str(bad)[:30])
        self.assertEqual(call(self.module, "POST", "/admin/access/pages", body={})[0], 422)
        self.assertEqual(self.sync(["reports"], groups="supervisor")[0], 403)
        self.assertNotIn(("PAGES", "REGISTRY"), self.table.items)

    def layout(self, nodes, groups="admin"):
        return call(self.module, "PUT", "/admin/access/menu", body={"nodes": nodes}, groups=groups)

    def test_saves_and_returns_the_menu_layout(self):
        nodes = [
            {"type": "page", "id": "dashboard"},
            {"type": "group", "id": "ops", "name": "  Operacion ", "icon": "folder", "children": ["whatsapp", "reports"]},
            {"type": "group", "id": "code:Admin", "name": "Admin", "icon": "settings", "children": []},
        ]
        status, data, _ = self.layout(nodes)
        self.assertEqual(status, 200)
        self.assertEqual(data["nodes"][1]["name"], "Operacion")
        stored = self.table.items[("MENU", "LAYOUT")]
        self.assertEqual(stored["nodes"], data["nodes"])
        self.assertEqual(stored["updatedBy"], "boss@example.com")
        self.assertEqual(access.menu_layout(), {"nodes": data["nodes"]})
        _, listing, _ = call(self.module, "GET", "/admin/access")
        self.assertEqual(listing["layout"], {"nodes": data["nodes"]})

    def test_saves_the_icons_chosen_for_pages(self):
        status, data, _ = call(
            self.module,
            "PUT",
            "/admin/access/menu",
            body={"nodes": [{"type": "page", "id": "dashboard"}], "pageIcons": {"dashboard": "home"}},
            groups="admin",
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["pageIcons"], {"dashboard": "home"})
        self.assertEqual(access.menu_layout()["pageIcons"], {"dashboard": "home"})

    def test_rejects_invalid_page_icons(self):
        for icons in ({"Bad Id": "home"}, {"dashboard": "NOT valid"}, {"dashboard": 3}, ["home"]):
            status, _, _ = call(
                self.module,
                "PUT",
                "/admin/access/menu",
                body={"nodes": [{"type": "page", "id": "dashboard"}], "pageIcons": icons},
                groups="admin",
            )
            self.assertEqual(status, 422, icons)

    def test_the_layout_is_null_until_one_is_saved(self):
        _, listing, _ = call(self.module, "GET", "/admin/access")
        self.assertIsNone(listing["layout"])

    def test_rejects_an_invalid_menu_layout(self):
        group = {"type": "group", "id": "ops", "name": "Ops", "icon": "folder", "children": ["whatsapp"]}
        invalid = {
            "bad type": [{"type": "link", "id": "whatsapp"}],
            "bad page id": [{"type": "page", "id": "Not Valid"}],
            "bad group id": [{**group, "id": "9x"}],
            "duplicate group id": [group, {**group, "name": "Other", "children": []}],
            "duplicate group name": [group, {**group, "id": "ops2", "name": "OPS", "children": []}],
            "empty name": [{**group, "name": "  "}],
            "long name": [{**group, "name": "x" * 31}],
            "bad icon": [{**group, "icon": "Folder 1"}],
            "page repeated": [{"type": "page", "id": "whatsapp"}, {"type": "page", "id": "whatsapp"}],
            "page in two groups": [group, {**group, "id": "ops2", "name": "Two"}],
            "page also at top level": [{"type": "page", "id": "whatsapp"}, group],
            "children not a list": [{**group, "children": "whatsapp"}],
            "too many nodes": [{"type": "page", "id": f"page_{n}"} for n in range(61)],
            "too many children": [{**group, "children": [f"page_{n}" for n in range(61)]}],
            "not a dict": ["whatsapp"],
        }
        for label, nodes in invalid.items():
            status, _, parsed = self.layout(nodes)
            self.assertEqual(status, 422, label)
            self.assertEqual(parsed["error"]["code"] if "error" in parsed else parsed.get("code"), "VALIDATION_ERROR", label)
        self.assertEqual(call(self.module, "PUT", "/admin/access/menu", body={})[0], 422)
        self.assertNotIn(("MENU", "LAYOUT"), self.table.items)

    def test_accepts_the_largest_valid_layout(self):
        nodes = [{"type": "page", "id": f"page_{n}"} for n in range(59)]
        nodes.append({"type": "group", "id": "big", "name": "Big", "icon": "folder", "children": [f"child_{n}" for n in range(60)]})
        self.assertEqual(self.layout(nodes)[0], 200)

    def test_deleting_the_layout_restores_the_code_default(self):
        self.layout([{"type": "page", "id": "dashboard"}])
        status, _, _ = call(self.module, "DELETE", "/admin/access/menu")
        self.assertEqual(status, 204)
        self.assertNotIn(("MENU", "LAYOUT"), self.table.items)
        self.assertIsNone(access.menu_layout())

    def test_the_layout_routes_need_access_manage(self):
        self.assertEqual(self.layout([], groups="supervisor")[0], 403)
        self.assertEqual(call(self.module, "DELETE", "/admin/access/menu", groups="supervisor")[0], 403)


class CustomRolesInUsersTest(unittest.TestCase):
    """admin-users offers and assigns the roles made from the web."""

    def setUp(self):
        access.clear_cache()
        self.addCleanup(access.clear_cache)
        table = FakeTable()
        table.put_item({"PK": "ROLE#supervisor", "SK": "META", "name": "Supervisor", "description": "Ve la bandeja", "system": False})
        patcher = mock.patch.object(access, "_access_table", return_value=table)
        patcher.start()
        self.addCleanup(patcher.stop)
        env = mock.patch.dict(os.environ, {"ACCESS_TABLE_NAME": "access"})
        env.start()
        self.addCleanup(env.stop)
        self.module, self.cognito = users_support.load_handler("admin")
        self.cognito.admin_list_groups_for_user.side_effect = lambda UserPoolId, Username: {
            "Groups": [{"GroupName": "supervisor"}]
        }

    def call(self, method, resource, username="", body=None, groups="admin"):
        return self.module.handler(users_support.request(method, resource, username, body, groups), None)

    def test_the_roles_list_includes_the_custom_role_with_its_name(self):
        response = self.call("GET", "/admin/roles")
        roles = {role["id"]: role for role in users_support.data(response)}
        self.assertEqual(roles["supervisor"]["name"], "Supervisor")
        self.assertEqual(roles["supervisor"]["description"], "Ve la bandeja")

    def test_a_user_with_the_custom_group_shows_that_role(self):
        self.cognito.list_users.return_value = {
            "Users": [{"Username": "ana@x", "Attributes": [{"Name": "email", "Value": "ana@x"}], "Enabled": True}]
        }
        users = users_support.data(self.call("GET", "/admin/users"))
        self.assertEqual(users[0]["roles"], ["supervisor"])

    def test_assigns_the_custom_role_through_its_group(self):
        self.cognito.admin_list_groups_for_user.side_effect = lambda UserPoolId, Username: {"Groups": []}
        response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["supervisor"]})
        self.assertEqual(response["statusCode"], 204)
        self.cognito.admin_add_user_to_group.assert_called_with(UserPoolId="pool", Username="ana@x", GroupName="supervisor")


if __name__ == "__main__":
    unittest.main()
