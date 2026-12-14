"""Roles and permissions: common.access, the role rules of admin-users, the
realtime authorizer and the chat permission checks.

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
from common.chat import http  # noqa: E402

import test_admin_users as users_support  # noqa: E402


def load(path: Path, name: str, env: dict | None = None):
    with mock.patch.dict(os.environ, env or {}):
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


def event_for(groups: str, resource: str = "/chat/conversations") -> dict:
    return {"resource": resource, "requestContext": {"authorizer": {"groups": groups, "username": "me@example.com"}}}


class FakeTable:
    def __init__(self, items: dict | None = None, fail: bool = False):
        self.items = items or {}
        self.fail = fail

    def get_item(self, Key):
        if self.fail:
            raise RuntimeError("DynamoDB down")
        item = self.items.get(Key["PK"])
        return {"Item": item} if item else {}


class AccessTest(unittest.TestCase):
    def setUp(self):
        access.clear_cache()
        self.addCleanup(access.clear_cache)
        patcher = mock.patch.object(access, "_access_table", return_value=None)
        self.table = patcher.start()
        self.addCleanup(patcher.stop)

    def test_defaults_without_a_table(self):
        self.assertTrue(access.has(["admin"], "users.manage"))
        self.assertTrue(access.has(["admin"], "users.manage"))
        self.assertFalse(access.has(["admin"], "agent.model"))
        self.assertFalse(access.has(["admin"], "agent"))

    def test_developer_has_everything_whatever_the_table_says(self):
        self.table.return_value = FakeTable({"ROLE#developer": {"menu": [], "actions": []}})
        permissions = access.permissions_for(["developer"])
        self.assertEqual(permissions["menu"], list(access.MENUS))
        self.assertEqual(permissions["actions"], list(access.ACTIONS))

    def test_developer_is_a_wildcard_for_pages_and_actions_even_unknown_ones(self):
        self.assertTrue(access.has(["developer"], "brand_new_page"))
        self.assertTrue(access.has(["developer"], "reports.export"))
        self.assertTrue(access.allowed(event_for("developer"), "brand_new_page"))
        self.assertFalse(access.has(["admin"], "brand_new_page"))
        self.assertNotIn("brand_new_page", access.permissions_for(["developer"])["menu"])

    def test_no_role_or_only_a_provider_group_has_no_access(self):
        self.assertEqual(access.roles_of([]), [])
        self.assertEqual(access.roles_of(None), [])
        self.assertEqual(access.roles_of(["us-east-1_abc_EntraID"]), [])
        self.assertEqual(access.roles_of(["us-east-1_abc_EntraID", "admin"]), ["admin"])
        self.assertEqual(access.permissions_for([]), {"roles": [], "menu": [], "actions": []})
        self.assertEqual(access.permissions_for(["us-east-1_abc_EntraID"]), {"roles": [], "menu": [], "actions": []})
        for permission in ("chat", "agent.test", "users.manage"):
            self.assertFalse(access.has([], permission))
            self.assertFalse(access.has(["us-east-1_abc_EntraID"], permission))

    def test_the_table_overrides_the_defaults_and_unknown_actions_are_dropped(self):
        self.table.return_value = FakeTable(
            {"ROLE#supervisor": {"menu": ["chat", "dashboard", "Bad Id"], "actions": ["agent.edit", "nope"]}}
        )
        permissions = access.permissions_for(["supervisor"])
        self.assertEqual(permissions["menu"], ["dashboard", "chat"])
        self.assertEqual(permissions["actions"], ["agent.edit"])

    def test_unknown_page_ids_are_kept_and_sorted_after_the_known_ones(self):
        self.table.return_value = FakeTable(
            {"ROLE#supervisor": {"menu": ["zeta_page", "reports", "chat", "alpha_page"], "actions": []}}
        )
        permissions = access.permissions_for(["supervisor"])
        self.assertEqual(permissions["menu"], ["chat", "alpha_page", "reports", "zeta_page"])
        self.assertTrue(access.has(["supervisor"], "reports"))

    def test_register_menu_defaults_to_the_admin_role_only(self):
        self.addCleanup(access.MENUS.pop, "reportes", None)
        self.addCleanup(lambda: access.DEFAULT_PERMISSIONS[access.ADMIN]["menu"].remove("reportes"))
        access.register_menu("reportes", "Reportes")
        self.assertEqual(access.MENUS["reportes"], "Reportes")
        self.assertIn("reportes", access.DEFAULT_PERMISSIONS[access.ADMIN]["menu"])
        self.assertEqual(list(access.DEFAULT_PERMISSIONS), [access.ADMIN])

    def test_menu_layout_is_read_cached_and_cleared(self):
        nodes = [{"type": "page", "id": "chat"}]
        table = FakeTable({"MENU": {"nodes": nodes}})
        self.table.return_value = table
        self.assertEqual(access.menu_layout(), {"nodes": nodes})
        table.items.clear()
        self.assertEqual(access.menu_layout(), {"nodes": nodes})
        access.clear_cache()
        self.assertIsNone(access.menu_layout())

    def test_menu_layout_is_none_without_a_table_or_when_unreadable(self):
        self.assertIsNone(access.menu_layout())
        access.clear_cache()
        self.table.return_value = FakeTable(fail=True)
        self.assertIsNone(access.menu_layout())

    def test_an_unreadable_table_denies_a_role_never_read(self):
        self.table.return_value = FakeTable(fail=True)
        self.assertFalse(access.has(["admin"], "users.manage"))
        self.assertFalse(access.has(["supervisor"], "users.manage"))
        self.assertTrue(access.has(["developer"], "users.manage"))

    def test_an_unreadable_table_serves_the_last_good_permissions(self):
        self.table.return_value = FakeTable({"ROLE#admin": {"menu": ["users"], "actions": ["users.manage"]}})
        self.assertTrue(access.has(["admin"], "users.manage"))
        access._cache["admin"] = (access._cache["admin"][0] - access.CACHE_SECONDS - 1, access._cache["admin"][1])
        self.table.return_value = FakeTable(fail=True)
        self.assertTrue(access.has(["admin"], "users.manage"))
        self.assertFalse(access.has(["admin"], "templates.manage"))

    def test_a_custom_role_gets_what_the_table_gives_it(self):
        self.table.return_value = FakeTable({"ROLE#supervisor": {"menu": ["chat"], "actions": ["agent.test"]}})
        self.assertTrue(access.has(["supervisor"], "chat"))
        self.assertFalse(access.has(["supervisor"], "users.manage"))
        self.assertFalse(access.has(["unknown-role"], "chat"))

    def test_assignable_roles(self):
        self.assertEqual(access.assignable_roles(["developer"]), ["developer", "admin"])
        self.assertEqual(access.assignable_roles(["admin"]), ["admin"])
        self.assertEqual(access.assignable_roles(["supervisor"]), [])
        self.assertEqual(access.assignable_roles([]), [])

    def test_chat_routes_check_the_permission_when_the_table_is_set(self):
        self.table.return_value = FakeTable(
            {"ROLE#supervisor": {"menu": ["chat"], "actions": ["agent.test"]}}
        )
        with mock.patch.dict(os.environ, {"ACCESS_TABLE_NAME": "access"}):
            self.assertTrue(http.is_allowed(event_for("supervisor"), "chat"))
            self.assertTrue(http.is_allowed(event_for("supervisor"), "agent.test"))
            self.assertFalse(http.is_allowed(event_for("supervisor"), "agent.edit"))
            self.assertFalse(http.is_allowed(event_for(""), "chat"))
            self.assertTrue(http.is_allowed(event_for("admin"), "users.manage"))
            self.assertTrue(http.is_allowed(event_for("developer"), "users.manage"))


class AdminUsersRolesTest(unittest.TestCase):
    """admin-users with the access-control table: who assigns which role."""

    def setUp(self):
        access.clear_cache()
        patcher = mock.patch.object(access, "_access_table", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        env = mock.patch.dict(os.environ, {"ACCESS_TABLE_NAME": "access"})
        env.start()
        self.addCleanup(env.stop)
        self.module, self.cognito = users_support.load_handler("admin")
        self.groups_of = {"dev@x": ["developer"], "boss@x": ["admin"], "ana@x": []}
        self.cognito.admin_list_groups_for_user.side_effect = lambda UserPoolId, Username: {
            "Groups": [{"GroupName": g} for g in self.groups_of.get(Username, [])]
        }

    def call(self, method, resource, username="", body=None, groups="admin"):
        return self.module.handler(users_support.request(method, resource, username, body, groups), None)

    def test_admin_is_offered_the_visible_roles_only(self):
        response = self.call("GET", "/admin/roles")
        self.assertEqual([role["id"] for role in users_support.data(response)], ["admin"])
        response = self.call("GET", "/admin/roles", groups="developer")
        self.assertEqual([role["id"] for role in users_support.data(response)], ["developer", "admin"])

    def test_a_role_without_user_permissions_cannot_manage_users(self):
        self.assertEqual(self.call("GET", "/admin/users", groups="supervisor")["statusCode"], 403)
        self.assertEqual(self.call("GET", "/admin/roles", groups="supervisor")["statusCode"], 403)

    def test_a_user_with_no_role_cannot_manage_users(self):
        self.assertEqual(self.call("GET", "/admin/users", groups="")["statusCode"], 403)

    def test_admin_does_not_see_developers(self):
        self.cognito.list_users.return_value = {
            "Users": [{"Username": name, "Attributes": [{"Name": "email", "Value": name}]} for name in self.groups_of]
        }
        listed = [user["username"] for user in users_support.data(self.call("GET", "/admin/users"))]
        self.assertNotIn("dev@x", listed)
        self.assertIn("ana@x", listed)
        listed = [user["username"] for user in users_support.data(self.call("GET", "/admin/users", groups="developer"))]
        self.assertIn("dev@x", listed)

    def test_admin_cannot_assign_developer(self):
        response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["developer"]})
        self.assertEqual(response["statusCode"], 403)
        self.cognito.admin_add_user_to_group.assert_not_called()

    def test_admin_cannot_touch_a_developer(self):
        for method, resource, body in (
            ("PATCH", "/admin/users/{username}", {"name": "x"}),
            ("DELETE", "/admin/users/{username}", None),
            ("PATCH", "/admin/users/{username}/status", {"enabled": False}),
            ("POST", "/admin/users/{username}/password", None),
        ):
            self.assertEqual(self.call(method, resource, "dev@x", body)["statusCode"], 403, method + resource)
        self.cognito.admin_delete_user.assert_not_called()
        self.cognito.admin_disable_user.assert_not_called()

    def test_developer_assigns_developer_and_the_user_is_signed_out(self):
        response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["developer"]}, groups="developer")
        self.assertEqual(response["statusCode"], 204)
        self.cognito.admin_add_user_to_group.assert_called_once_with(UserPoolId="pool", Username="ana@x", GroupName="developer")
        self.cognito.admin_remove_user_from_group.assert_not_called()
        self.cognito.admin_user_global_sign_out.assert_called_once_with(UserPoolId="pool", Username="ana@x")

    def test_same_roles_do_not_sign_out(self):
        self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": []})
        self.cognito.admin_user_global_sign_out.assert_not_called()

    def test_admin_gives_admin_to_a_user_with_no_role(self):
        response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["admin"]})
        self.assertEqual(response["statusCode"], 204)
        self.cognito.admin_add_user_to_group.assert_called_once_with(UserPoolId="pool", Username="ana@x", GroupName="admin")
        self.cognito.admin_user_global_sign_out.assert_called_once()


    def test_admin_cannot_assign_a_role_holding_a_permission_it_lacks(self):
        # "ops" holds agent.model, which the admin role does not.
        table = FakeTable({"ROLE#ops": {"menu": ["users"], "actions": ["agent.model"]}})
        table.scan = lambda **kwargs: {"Items": [{"PK": "ROLE#ops", "SK": "META", "name": "Ops"}]}
        with mock.patch.object(access, "_access_table", return_value=table):
            offered = [role["id"] for role in users_support.data(self.call("GET", "/admin/roles"))]
            self.assertNotIn("ops", offered)
            response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["ops"]})
            self.assertEqual(response["statusCode"], 403)
            created = self.call("POST", "/admin/users", body={"email": "new@x", "roles": ["ops"]})
            self.assertEqual(created["statusCode"], 403)
            offered = [role["id"] for role in users_support.data(self.call("GET", "/admin/roles", groups="developer"))]
            self.assertIn("ops", offered)
        self.cognito.admin_add_user_to_group.assert_not_called()
        self.cognito.admin_create_user.assert_not_called()

    def test_a_limited_user_manager_cannot_touch_an_admin(self):
        # users.assign_roles + users.manage only: every permission of admin is not held.
        table = FakeTable({"ROLE#hr": {"menu": [], "actions": ["users.manage", "users.assign_roles"]}})
        with mock.patch.object(access, "_access_table", return_value=table):
            offered = [role["id"] for role in users_support.data(self.call("GET", "/admin/roles", groups="hr"))]
            self.assertNotIn("admin", offered)
            for method, resource, body in (
                ("PATCH", "/admin/users/{username}", {"email": "evil@x.com"}),
                ("PATCH", "/admin/users/{username}", {"roles": []}),
                ("DELETE", "/admin/users/{username}", None),
                ("PATCH", "/admin/users/{username}/status", {"enabled": False}),
                ("POST", "/admin/users/{username}/password", None),
            ):
                self.assertEqual(self.call(method, resource, "boss@x", body, groups="hr")["statusCode"], 403, method + resource)
            self.assertEqual(self.call("PATCH", "/admin/users/{username}", "boss@x", {"roles": ["admin"]}, groups="hr")["statusCode"], 403)
        self.cognito.admin_set_user_password.assert_not_called()
        self.cognito.admin_update_user_attributes.assert_not_called()
        self.cognito.admin_delete_user.assert_not_called()

    def test_admin_still_manages_admins_and_a_developer_everyone(self):
        self.assertEqual(self.call("PATCH", "/admin/users/{username}", "boss@x", {"name": "Boss"})["statusCode"], 204)
        self.assertEqual(self.call("POST", "/admin/users/{username}/password", "boss@x", groups="developer")["statusCode"], 200)

    def test_a_role_created_moments_ago_can_be_assigned_despite_the_cache(self):
        self.assertEqual(access.custom_roles(), [])
        table = mock.MagicMock()
        table.get_item.return_value = {}
        table.scan.return_value = {"Items": [{"PK": "ROLE#ventas", "SK": "META", "name": "Ventas"}]}
        with mock.patch.object(access, "_access_table", return_value=table):
            response = self.call("PATCH", "/admin/users/{username}", "ana@x", {"roles": ["ventas"]})
            offered = [role["id"] for role in users_support.data(self.call("GET", "/admin/roles"))]
        self.assertEqual(response["statusCode"], 204)
        self.assertIn("ventas", offered)
        self.cognito.admin_add_user_to_group.assert_called_once_with(UserPoolId="pool", Username="ana@x", GroupName="ventas")


class PreTokenTest(unittest.TestCase):
    def setUp(self):
        self.cognito = mock.MagicMock()
        sys.modules.setdefault("boto3", types.ModuleType("boto3"))
        with mock.patch.object(sys.modules["boto3"], "client", mock.MagicMock(return_value=self.cognito), create=True):
            self.module = load(
                ROOT / "src" / "lambda" / "access" / "pre-token" / "index.py",
                "pre_token",
                {"DEVELOPER_EMAILS": "dev@x.com, Boss@x.com", "TRUSTED_EMAIL_PROVIDERS": "EntraID"},
            )

    def event(self, email, groups, verified="true", username="EntraID_abc"):
        attributes = {"email": email}
        if verified is not None:
            attributes["email_verified"] = verified
        return {
            "userPoolId": "pool",
            "userName": username,
            "request": {"userAttributes": attributes, "groupConfiguration": {"groupsToOverride": groups}},
            "response": {},
        }

    def test_an_unverified_developer_email_gets_no_role(self):
        for verified in ("false", None):
            result = self.module.handler(self.event("dev@x.com", [], verified, "Google_123"), None)
            self.assertEqual(result["response"], {})
        self.cognito.admin_add_user_to_group.assert_not_called()

    def test_a_trusted_provider_counts_even_without_the_claim(self):
        result = self.module.handler(self.event("dev@x.com", [], None, "EntraID_abc"), None)
        self.assertIn("developer", result["response"]["claimsOverrideDetails"]["groupOverrideDetails"]["groupsToOverride"])

    def test_a_native_user_created_by_an_admin_is_verified(self):
        result = self.module.handler(self.event("dev@x.com", [], "true", "dev@x.com"), None)
        self.assertIn("developer", result["response"]["claimsOverrideDetails"]["groupOverrideDetails"]["groupsToOverride"])

    def test_a_developer_email_without_the_group_joins_it_in_this_token(self):
        result = self.module.handler(self.event("DEV@x.com", ["us-east-1_pool_EntraID"]), None)
        self.cognito.admin_add_user_to_group.assert_called_once_with(
            UserPoolId="pool", Username="EntraID_abc", GroupName="developer"
        )
        self.assertEqual(
            result["response"]["claimsOverrideDetails"]["groupOverrideDetails"]["groupsToOverride"],
            ["us-east-1_pool_EntraID", "developer"],
        )

    def test_a_developer_already_in_the_group_passes_unchanged(self):
        result = self.module.handler(self.event("dev@x.com", ["developer"]), None)
        self.cognito.admin_add_user_to_group.assert_not_called()
        self.assertEqual(result["response"], {})

    def test_any_other_user_gets_no_role(self):
        result = self.module.handler(self.event("ana@x.com", []), None)
        self.cognito.admin_add_user_to_group.assert_not_called()
        self.assertEqual(result["response"], {})

    def test_a_cognito_failure_never_blocks_the_sign_in(self):
        self.cognito.admin_add_user_to_group.side_effect = RuntimeError("throttled")
        result = self.module.handler(self.event("dev@x.com", []), None)
        self.assertEqual(result["response"]["claimsOverrideDetails"]["groupOverrideDetails"]["groupsToOverride"], ["developer"])

    def test_a_malformed_event_passes_unchanged(self):
        event = {"request": None}
        self.assertEqual(self.module.handler(event, None), event)


class RealtimeAuthorizerTest(unittest.TestCase):
    def setUp(self):
        access.clear_cache()
        patcher = mock.patch.object(access, "_access_table", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        jwt_module = types.ModuleType("jwt")
        jwt_module.PyJWKClient = mock.MagicMock()
        jwt_module.decode = mock.MagicMock()
        self.jwt = jwt_module
        with mock.patch.dict(sys.modules, {"jwt": jwt_module}):
            self.module = load(
                ROOT / "src" / "lambda" / "access" / "appsync-authorizer" / "index.py",
                "appsync_authorizer",
                {"USER_POOL_ID": "pool", "APP_CLIENT_ID": "client"},
            )

    def claims(self, groups, **extra):
        return {"sub": "u1", "token_use": "id", "aud": "client", "cognito:groups": groups, **extra}

    def test_a_role_with_the_chat_is_authorized(self):
        self.jwt.decode.return_value = self.claims(["developer"])
        result = self.module.handler({"authorizationToken": "Bearer t"}, None)
        self.assertTrue(result["isAuthorized"])
        self.assertEqual(result["ttlOverride"], 300)
        # The subscription resolver needs the sub to allow only the user's own channel.
        self.assertEqual(result["resolverContext"]["sub"], "u1")

    def test_no_role_is_denied(self):
        self.jwt.decode.return_value = self.claims(None)
        self.assertFalse(self.module.handler({"authorizationToken": "t"}, None)["isAuthorized"])

    def test_a_role_without_the_chat_is_denied(self):
        self.jwt.decode.return_value = self.claims(["visitor"])
        self.assertFalse(self.module.handler({"authorizationToken": "t"}, None)["isAuthorized"])

    def test_a_bad_token_or_another_client_is_denied(self):
        self.jwt.decode.side_effect = ValueError("bad signature")
        self.assertFalse(self.module.handler({"authorizationToken": "t"}, None)["isAuthorized"])
        self.jwt.decode.side_effect = None
        self.jwt.decode.return_value = self.claims(["admin"], aud="other")
        self.assertFalse(self.module.handler({"authorizationToken": "t"}, None)["isAuthorized"])
        self.assertFalse(self.module.handler({}, None)["isAuthorized"])


class MePermissionsTest(unittest.TestCase):
    def setUp(self):
        access.clear_cache()
        self.addCleanup(access.clear_cache)

    def call(self, groups, table=None):
        with mock.patch.object(access, "_access_table", return_value=table):
            module = load(ROOT / "src" / "lambda" / "access" / "me-permissions" / "index.py", "me_permissions")
            return json.loads(module.handler(event_for(groups), None)["body"])["data"]

    def test_returns_the_union_of_the_roles(self):
        body = self.call("admin,developer")
        self.assertEqual(body["roles"], ["admin", "developer"])
        self.assertIn("users", body["menu"])
        self.assertIsNone(body["layout"])

    def test_a_user_without_role_gets_nothing(self):
        body = self.call("")
        self.assertEqual(body, {"roles": [], "menu": [], "actions": [], "layout": None})

    def test_returns_the_saved_layout(self):
        nodes = [{"type": "group", "id": "ops", "name": "Ops", "icon": "folder", "children": ["chat"]}]
        body = self.call("admin", FakeTable({"MENU": {"nodes": nodes}}))
        self.assertEqual(body["layout"], {"nodes": nodes})


if __name__ == "__main__":
    unittest.main()
