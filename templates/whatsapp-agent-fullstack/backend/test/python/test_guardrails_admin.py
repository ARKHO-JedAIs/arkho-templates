"""guardrails-admin: the Guardrails tab's API, with Bedrock and Parameter Store faked.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import datetime
import importlib.util
import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
LAMBDA_DIR = ROOT / "src" / "lambda" / "agent" / "guardrails-admin"
sys.path.insert(0, str(ROOT / "src" / "layer" / "python-common" / "python"))
sys.path.insert(0, str(LAMBDA_DIR))

from common import access  # noqa: E402
from common.whatsapp import guardrail_settings  # noqa: E402

import guardrail_config  # noqa: E402


class FakeClientError(Exception):
    def __init__(self, code, message="boom"):
        super().__init__(message)
        self.response = {"Error": {"Code": code, "Message": message}}


def load_lambda():
    for name in ("boto3", "botocore"):
        sys.modules.setdefault(name, types.ModuleType(name))
    exceptions = types.ModuleType("botocore.exceptions")
    exceptions.ClientError = FakeClientError
    sys.modules["botocore.exceptions"] = exceptions
    with mock.patch.dict(os.environ, {"AGENT_GUARDRAIL_NAME": "probe-dev-agent"}):
        spec = importlib.util.spec_from_file_location("guardrails_admin", LAMBDA_DIR / "index.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


class FakeBedrock:
    """The few Bedrock calls the Lambda makes, over one guardrail."""

    def __init__(self):
        self.guardrail = None
        self.versions = []
        self.snapshots = {}
        self.created = []
        self.updated = []
        self.deleted = []

    def list_guardrails(self, **kwargs):
        if not self.guardrail:
            return {"guardrails": []}
        draft = {"id": "gr-1", "name": "probe-dev-agent", "version": "DRAFT"}
        if kwargs.get("guardrailIdentifier"):
            published = [
                {"id": "gr-1", "version": str(n), "description": comment, "createdAt": datetime.datetime(2026, 12, n)}
                for n, comment in self.versions
            ]
            return {"guardrails": [draft, *published]}
        return {"guardrails": [draft]}

    def create_guardrail(self, **kwargs):
        self.created.append(kwargs)
        self.guardrail = dict(kwargs)
        return {"guardrailId": "gr-1"}

    def update_guardrail(self, **kwargs):
        self.updated.append(kwargs)
        self.guardrail = dict(kwargs)
        return {"guardrailId": "gr-1"}

    def delete_guardrail(self, **kwargs):
        if not self.guardrail:
            raise FakeClientError("ResourceNotFoundException")
        version = kwargs.get("guardrailVersion")
        if version:
            self.versions = [item for item in self.versions if str(item[0]) != version]
            self.deleted.append(f"{kwargs['guardrailIdentifier']}:{version}")
            return
        self.deleted.append(kwargs["guardrailIdentifier"])
        self.guardrail = None
        self.versions = []

    def create_guardrail_version(self, **kwargs):
        number = len(self.versions) + 1
        self.versions.append((number, kwargs.get("description", "")))
        self.snapshots[str(number)] = dict(self.guardrail)
        return {"version": str(number)}

    def get_guardrail(self, guardrailIdentifier, guardrailVersion):
        if not self.guardrail:
            raise FakeClientError("ResourceNotFoundException")
        arguments = self.snapshots.get(guardrailVersion, self.guardrail)
        return {
            "contentPolicy": {"filters": (arguments.get("contentPolicyConfig") or {}).get("filtersConfig", [])},
            "topicPolicy": {"topics": (arguments.get("topicPolicyConfig") or {}).get("topicsConfig", [])},
            "wordPolicy": {"words": (arguments.get("wordPolicyConfig") or {}).get("wordsConfig", [])},
            "sensitiveInformationPolicy": {
                "piiEntities": (arguments.get("sensitiveInformationPolicyConfig") or {}).get("piiEntitiesConfig", []),
                "regexes": (arguments.get("sensitiveInformationPolicyConfig") or {}).get("regexesConfig", []),
            },
            "blockedInputMessaging": arguments["blockedInputMessaging"],
            "blockedOutputsMessaging": arguments["blockedOutputsMessaging"],
        }

    def apply_guardrail(self, **kwargs):
        text = kwargs["content"][0]["text"]["text"]
        if "correo" in text:
            return {
                "action": "GUARDRAIL_INTERVENED",
                "outputs": [{"text": "mi correo es {EMAIL}"}],
                "assessments": [
                    {"sensitiveInformationPolicy": {"piiEntities": [{"type": "EMAIL", "action": "ANONYMIZED"}]}}
                ],
            }
        blocked = "insulto" in text
        return {
            "action": "GUARDRAIL_INTERVENED" if blocked else "NONE",
            "outputs": [{"text": "No puedo ayudarte con eso."}] if blocked else [],
            "assessments": [{"contentPolicy": {"filters": [{"type": "INSULTS", "action": "BLOCKED"}]}}] if blocked else [],
        }


def call(module, method, resource, body=None, groups="developer", path=None):
    event = {
        "httpMethod": method,
        "resource": resource,
        "pathParameters": path,
        "body": json.dumps(body) if body is not None else None,
        "requestContext": {"authorizer": {"username": "dev@example.com", "groups": groups}},
    }
    response = module.handler(event, None)
    parsed = json.loads(response["body"]) if response.get("body") else {}
    return response["statusCode"], parsed.get("data"), parsed


BASE = "/admin/agent/guardrails"
VERSION_ROUTE = BASE + "/versions/{version}"
CONFIG = {"filters": {"hate": True, "insults": True}, "words": ["rival"], "pii": {"EMAIL": "ANONYMIZE"}}


class GuardrailsAdminTest(unittest.TestCase):
    def setUp(self):
        access.clear_cache()
        self.addCleanup(access.clear_cache)
        patcher = mock.patch.object(access, "_access_table", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.module = load_lambda()
        self.bedrock = FakeBedrock()
        self.stored = guardrail_settings.defaults()
        self.write = mock.MagicMock(side_effect=lambda settings: self.stored.update(json.loads(json.dumps(settings))))
        patchers = (
            mock.patch.object(self.module, "client", side_effect=lambda service: self.bedrock),
            mock.patch.object(guardrail_settings, "read", side_effect=lambda force=False: json.loads(json.dumps(self.stored))),
            mock.patch.object(guardrail_settings, "write", self.write),
        )
        for item in patchers:
            item.start()
            self.addCleanup(item.stop)

    def save_draft(self, config=None):
        return call(self.module, "PUT", f"{BASE}/draft", {"config": config or CONFIG})

    def test_a_person_without_the_page_cannot_read_and_one_without_the_permission_cannot_write(self):
        self.assertEqual(call(self.module, "GET", BASE, groups="admin")[0], 403)
        self.assertEqual(call(self.module, "PUT", f"{BASE}/draft", {"config": CONFIG}, groups="admin")[0], 403)

    def test_before_the_first_save_the_screen_gets_the_defaults(self):
        status, data, _ = call(self.module, "GET", BASE)
        self.assertEqual(status, 200)
        self.assertFalse(data["exists"])
        self.assertEqual(data["settings"]["mode"], "prompt")
        self.assertEqual(data["draft"], guardrail_config.default_config())

    def test_the_first_save_creates_the_guardrail_and_remembers_its_id(self):
        status, data, _ = self.save_draft()
        self.assertEqual(status, 200)
        created = self.bedrock.created[0]
        self.assertEqual(created["name"], "probe-dev-agent")
        self.assertEqual(created["wordPolicyConfig"], {"wordsConfig": [{"text": "rival"}]})
        self.assertEqual(self.stored["aws"]["guardrailId"], "gr-1")
        self.assertTrue(data["exists"])
        self.assertEqual(data["draft"]["words"], ["rival"])
        self.assertTrue(data["draft"]["filters"]["hate"])
        self.assertEqual(data["draft"]["pii"]["EMAIL"], "ANONYMIZE")

    def test_the_next_save_updates_it(self):
        self.save_draft()
        self.save_draft({**CONFIG, "words": ["rival", "oferta"]})
        self.assertEqual(len(self.bedrock.created), 1)
        self.assertEqual(self.bedrock.updated[0]["guardrailIdentifier"], "gr-1")
        self.assertEqual(len(self.bedrock.updated[0]["wordPolicyConfig"]["wordsConfig"]), 2)

    def test_a_draft_with_nothing_on_is_refused(self):
        everything_off = {"filters": {key: False for key in guardrail_config.FILTERS}}
        status, _, parsed = self.save_draft(everything_off)
        self.assertEqual(status, 422)
        self.assertEqual(self.bedrock.created, [])
        self.assertIn("at least one", json.dumps(parsed))

    def test_an_invalid_pattern_is_refused(self):
        bad = {"patterns": [{"name": "RUT", "pattern": "([", "action": "BLOCK"}]}
        self.assertEqual(self.save_draft(bad)[0], 422)

    def test_publishing_makes_the_version_the_one_in_use(self):
        self.assertEqual(call(self.module, "POST", f"{BASE}/publish", {})[0], 409)
        self.save_draft()
        status, data, _ = call(self.module, "POST", f"{BASE}/publish", {"comment": "first"})
        self.assertEqual(status, 200)
        self.assertEqual(self.stored["aws"]["activeVersion"], "1")
        self.assertEqual(data["versions"], [{"version": "1", "createdAt": "2026-12-01T00:00:00", "comment": "first"}])
        self.assertFalse(data["hasChanges"])

    def test_the_draft_shows_changes_after_an_edit(self):
        self.save_draft()
        call(self.module, "POST", f"{BASE}/publish", {})
        _, data, _ = self.save_draft({**CONFIG, "words": ["otra"]})
        self.assertTrue(data["hasChanges"])

    def test_the_guardrail_cannot_be_chosen_before_a_version_exists(self):
        status, _, _ = call(self.module, "PUT", f"{BASE}/settings", {"mode": "aws"})
        self.assertEqual(status, 422)
        self.save_draft()
        call(self.module, "POST", f"{BASE}/publish", {})
        status, data, _ = call(self.module, "PUT", f"{BASE}/settings", {"mode": "aws"})
        self.assertEqual(status, 200)
        self.assertEqual(data["settings"]["mode"], "aws")

    def test_deleting_the_guardrail_removes_it_and_goes_back_to_by_prompt(self):
        self.save_draft()
        call(self.module, "POST", f"{BASE}/publish", {})
        call(self.module, "PUT", f"{BASE}/settings", {"mode": "aws"})
        status, data, _ = call(self.module, "DELETE", BASE)
        self.assertEqual(status, 200)
        self.assertEqual(self.bedrock.deleted, ["gr-1"])
        self.assertEqual(self.stored["mode"], "prompt")
        self.assertEqual(self.stored["aws"], {"guardrailId": "", "activeVersion": ""})
        self.assertFalse(data["exists"])
        self.assertEqual(data["versions"], [])

    def test_deleting_when_there_is_no_guardrail_only_resets_the_settings(self):
        self.stored["aws"]["guardrailId"] = "gone"
        status, data, _ = call(self.module, "DELETE", BASE)
        self.assertEqual(status, 200)
        self.assertEqual(self.bedrock.deleted, [])
        self.assertEqual(self.stored["aws"]["guardrailId"], "")

    def test_a_guardrail_already_gone_from_bedrock_is_not_an_error(self):
        self.save_draft()
        self.bedrock.delete_guardrail = mock.MagicMock(side_effect=FakeClientError("ResourceNotFoundException"))
        self.assertEqual(call(self.module, "DELETE", BASE)[0], 200)
        self.assertEqual(self.stored["aws"]["guardrailId"], "")

    def publish_versions(self, count):
        self.save_draft()
        for _ in range(count):
            call(self.module, "POST", f"{BASE}/publish", {})

    def delete_version(self, version, body=None, groups="developer"):
        return call(self.module, "DELETE", VERSION_ROUTE, body, groups=groups, path={"version": version})

    def test_a_version_not_in_use_is_deleted_and_the_rest_stay(self):
        self.publish_versions(2)
        status, data, _ = self.delete_version("1")
        self.assertEqual(status, 200)
        self.assertEqual(self.bedrock.deleted, ["gr-1:1"])
        self.assertEqual([item["version"] for item in data["versions"]], ["2"])
        self.assertEqual(self.stored["aws"]["activeVersion"], "2")

    def test_the_version_in_use_needs_another_one_to_take_its_place(self):
        self.publish_versions(2)
        status, _, _ = self.delete_version("2")
        self.assertEqual(status, 422)
        self.assertEqual(self.delete_version("2", {"replaceWith": "2"})[0], 422)
        self.assertEqual(self.delete_version("2", {"replaceWith": "9"})[0], 422)
        self.assertEqual(self.bedrock.deleted, [])

    def test_the_version_in_use_is_replaced_before_it_is_deleted(self):
        self.publish_versions(2)
        status, data, _ = self.delete_version("2", {"replaceWith": "1"})
        self.assertEqual(status, 200)
        self.assertEqual(self.stored["aws"]["activeVersion"], "1")
        self.assertEqual(self.bedrock.deleted, ["gr-1:2"])
        self.assertEqual([item["version"] for item in data["versions"]], ["1"])

    def test_the_only_version_cannot_be_deleted_on_its_own(self):
        self.publish_versions(1)
        status, _, _ = self.delete_version("1", {"replaceWith": "1"})
        self.assertEqual(status, 409)
        self.assertEqual(self.bedrock.deleted, [])

    def test_deleting_a_version_that_does_not_exist_is_a_404(self):
        self.publish_versions(2)
        self.assertEqual(self.delete_version("7")[0], 404)

    def test_only_who_can_change_the_guardrails_can_delete_a_version(self):
        self.publish_versions(2)
        self.assertEqual(self.delete_version("1", groups="viewer")[0], 403)
        self.assertEqual(self.bedrock.deleted, [])

    def test_only_who_can_change_the_guardrails_can_delete_one(self):
        self.save_draft()
        self.assertEqual(call(self.module, "DELETE", BASE, groups="viewer")[0], 403)
        self.assertEqual(self.bedrock.deleted, [])

    def test_by_prompt_switches_and_words_are_saved(self):
        body = {"prompt": {"filters": {"sexual": False}, "words": ["rival", "Rival", " "], "message": "No."}}
        status, data, _ = call(self.module, "PUT", f"{BASE}/settings", body)
        self.assertEqual(status, 200)
        self.assertFalse(data["settings"]["prompt"]["filters"]["sexual"])
        self.assertEqual(data["settings"]["prompt"]["words"], ["rival"])
        self.assertEqual(call(self.module, "PUT", f"{BASE}/settings", {"prompt": {"filters": {"sexual_minors": False}}})[0], 422)
        self.assertEqual(call(self.module, "PUT", f"{BASE}/settings", {"mode": "other"})[0], 422)

    def test_rollback_goes_to_an_existing_version_only(self):
        self.save_draft()
        call(self.module, "POST", f"{BASE}/publish", {})
        self.save_draft({**CONFIG, "words": ["otra"]})
        call(self.module, "POST", f"{BASE}/publish", {})
        self.assertEqual(self.stored["aws"]["activeVersion"], "2")
        self.assertEqual(call(self.module, "POST", f"{BASE}/rollback", {"version": "1"})[0], 200)
        self.assertEqual(self.stored["aws"]["activeVersion"], "1")
        self.assertEqual(call(self.module, "POST", f"{BASE}/rollback", {"version": "9"})[0], 404)

    def test_a_version_shows_what_it_contains(self):
        self.save_draft()
        call(self.module, "POST", f"{BASE}/publish", {})
        status, data, _ = call(self.module, "GET", VERSION_ROUTE, path={"version": "1"})
        self.assertEqual(status, 200)
        self.assertEqual(data["config"]["words"], ["rival"])
        self.assertEqual(call(self.module, "GET", VERSION_ROUTE, path={"version": "x"})[0], 404)

    def test_testing_a_message_says_what_was_found(self):
        self.assertEqual(call(self.module, "POST", f"{BASE}/test", {"text": "hola"})[0], 409)
        self.save_draft()
        status, data, _ = call(self.module, "POST", f"{BASE}/test", {"text": "eres un insulto"})
        self.assertEqual(status, 200)
        self.assertEqual(
            data,
            {"blocked": True, "masked": False, "message": "No puedo ayudarte con eso.", "found": ["filter:insults"]},
        )
        _, clean, _ = call(self.module, "POST", f"{BASE}/test", {"text": "hola"})
        self.assertEqual(clean, {"blocked": False, "masked": False, "message": "", "found": []})
        _, masked, _ = call(self.module, "POST", f"{BASE}/test", {"text": "mi correo es a@b.cl"})
        self.assertEqual(
            masked, {"blocked": False, "masked": True, "message": "mi correo es {EMAIL}", "found": ["pii:email"]}
        )
        self.assertEqual(call(self.module, "POST", f"{BASE}/test", {"text": ""})[0], 422)

    def test_a_validation_error_from_bedrock_is_a_422(self):
        self.bedrock.create_guardrail = mock.MagicMock(side_effect=FakeClientError("ValidationException", "bad topic"))
        status, _, parsed = self.save_draft()
        self.assertEqual(status, 422)
        self.assertIn("bad topic", json.dumps(parsed))


class ConfigTest(unittest.TestCase):
    def test_sensitive_data_rules_are_enabled_for_input_and_output(self):
        config = guardrail_config.normalize(
            {"pii": {"EMAIL": "ANONYMIZE"}, "patterns": [{"name": "RUT", "pattern": "[0-9]+-[0-9kK]", "action": "BLOCK"}]}
        )
        policy = guardrail_config.to_api(config)["sensitiveInformationPolicyConfig"]
        for rule in policy["piiEntitiesConfig"] + policy["regexesConfig"]:
            self.assertEqual(rule["inputAction"], rule["action"])
            self.assertEqual(rule["outputAction"], rule["action"])
            self.assertTrue(rule["inputEnabled"] and rule["outputEnabled"])

    def test_what_goes_to_bedrock_comes_back_the_same(self):
        config = guardrail_config.normalize(
            {
                "filters": {"hate": True, "insults": False, "promptAttack": True},
                "topics": [{"name": "Politics", "definition": "Talk about elections", "examples": ["who wins?"]}],
                "words": ["rival"],
                "pii": {"EMAIL": "ANONYMIZE", "PHONE": "BLOCK"},
                "patterns": [{"name": "RUT", "pattern": r"\d{1,2}\.\d{3}\.\d{3}-[\dkK]", "action": "BLOCK"}],
            }
        )
        arguments = guardrail_config.to_api(config)
        guardrail = {
            "contentPolicy": {"filters": arguments["contentPolicyConfig"]["filtersConfig"]},
            "topicPolicy": {"topics": arguments["topicPolicyConfig"]["topicsConfig"]},
            "wordPolicy": {"words": arguments["wordPolicyConfig"]["wordsConfig"]},
            "sensitiveInformationPolicy": {
                "piiEntities": arguments["sensitiveInformationPolicyConfig"]["piiEntitiesConfig"],
                "regexes": arguments["sensitiveInformationPolicyConfig"]["regexesConfig"],
            },
            "blockedInputMessaging": arguments["blockedInputMessaging"],
            "blockedOutputsMessaging": arguments["blockedOutputsMessaging"],
        }
        self.assertEqual(guardrail_config.from_api(guardrail), config)

    def test_a_switched_on_filter_is_applied_at_the_highest_strength(self):
        filters = guardrail_config.to_api(guardrail_config.normalize({}))["contentPolicyConfig"]["filtersConfig"]
        by_type = {item["type"]: item for item in filters}
        self.assertEqual(by_type["HATE"], {"type": "HATE", "inputStrength": "HIGH", "outputStrength": "HIGH"})
        self.assertEqual(by_type["PROMPT_ATTACK"]["outputStrength"], "NONE")
        self.assertNotIn("MISCONDUCT", by_type)

    def test_invalid_values_are_refused(self):
        for raw in (
            [],
            {"filters": {"unknown": True}},
            {"filters": {"hate": "yes"}},
            {"topics": [{"name": "A"}]},
            {"topics": [{"name": "A", "definition": "d"}, {"name": "a", "definition": "d"}]},
            {"pii": {"EMAIL": "MAYBE"}},
            {"pii": {"SSN": "BLOCK"}},
            {"patterns": [{"name": "x", "pattern": "(", "action": "BLOCK"}]},
            {"messages": {"input": ""}},
            {"words": "rival"},
        ):
            with self.assertRaises(guardrail_config.ConfigError, msg=str(raw)):
                guardrail_config.normalize(raw)


if __name__ == "__main__":
    unittest.main()
