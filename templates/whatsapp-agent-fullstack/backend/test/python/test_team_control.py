"""Team control of a conversation: hold it while the agent answers, write to the agent
from the web, and ask the customer who to continue with after a quiet period with a person.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import json
import unittest
from unittest import mock

import test_inbox as inbox
import test_ws_handler as support

agent = support.agent
http = support.http
messaging = support.messaging
realtime = support.realtime
store = support.store
ws_handler = support.ws_handler
put_control = inbox.put_control
agent_message = inbox.load("agent-message")

from common.whatsapp import agent_settings  # noqa: E402

PHONE = "56911111111"
WHEN = "2026-10-01T10:00:00.000+00:00"


class ViewTest(unittest.TestCase):
    def test_the_view_has_the_hold_and_the_pending_choice(self):
        view = store.conversation_view(
            {"phone": PHONE, "held_by": "ana@example.com", "held_at": WHEN, "pending_choice": True, "pending_message": {"text": "x"}}
        )
        self.assertEqual(view["takenBy"], "ana@example.com")
        self.assertEqual(view["takenAt"], WHEN)
        self.assertIs(view["pendingChoice"], True)
        for internal in ("held_by", "held_at", "pending_choice", "pending_message"):
            self.assertNotIn(internal, view)

    def test_a_conversation_without_them_shows_null_and_false(self):
        view = store.conversation_view({"phone": PHONE})
        self.assertEqual((view["takenBy"], view["takenAt"], view["pendingChoice"]), (None, None, False))


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.table = mock.MagicMock()
        self.table.update_item.return_value = {"Attributes": {"phone": PHONE}}
        mock.patch.object(store, "conversations_table", self.table).start()
        self.addCleanup(mock.patch.stopall)

    def call(self) -> dict:
        return self.table.update_item.call_args.kwargs

    def test_both_modes_clear_the_hold_and_the_pending_question(self):
        for mode in (store.HUMAN_MODE, store.ASSISTANT_MODE):
            store.set_mode(PHONE, mode, "ana", "ana@example.com")
            removed = self.call()["UpdateExpression"].split("REMOVE")[1]
            for attribute in ("held_by", "held_at", "pending_choice", "pending_message"):
                self.assertIn(attribute, removed, mode)

    def test_hold_and_release(self):
        store.hold(PHONE, "ana@example.com")
        self.assertEqual(self.call()["ExpressionAttributeValues"][":by"], "ana@example.com")
        store.release(PHONE)
        self.assertEqual(self.call()["UpdateExpression"], "REMOVE held_by, held_at")

    def test_claiming_a_question_is_conditional_and_loses_to_an_earlier_one(self):
        self.assertIsNotNone(store.claim_pending_choice(PHONE, {"message_id": "m1"}))
        self.assertIn("attribute_not_exists(pending_choice)", self.call()["ConditionExpression"])
        self.table.update_item.side_effect = inbox.client_error("ConditionalCheckFailedException")
        self.assertIsNone(store.claim_pending_choice(PHONE, {"message_id": "m2"}))

    def test_resolving_returns_the_triggering_message_or_none_when_nothing_is_pending(self):
        self.table.update_item.return_value = {"Attributes": {"pending_choice": True, "pending_message": {"message_id": "m1"}}}
        self.assertEqual(store.resolve_pending_choice(PHONE, assistant=True), {"message_id": "m1"})
        call = self.call()
        self.assertEqual(call["ConditionExpression"], "pending_choice = :yes")
        self.assertIn("SET #mode = :assistant", call["UpdateExpression"])
        store.resolve_pending_choice(PHONE, assistant=False)
        self.assertNotIn("SET", self.call()["UpdateExpression"])
        self.table.update_item.side_effect = inbox.client_error("ConditionalCheckFailedException")
        self.assertIsNone(store.resolve_pending_choice(PHONE, assistant=True))


class ControlTest(unittest.TestCase):
    def setUp(self):
        self.current = {"phone": PHONE, "mode": "assistant"}
        self.saved = []

        def save_message(phone, direction, message_type, text="", **extra):
            item = {"phone": phone, "direction": direction, "type": message_type, "message": text, **extra}
            self.saved.append(item)
            return item

        def update(**fields):
            self.current = {**self.current, **fields}
            return dict(self.current)

        def set_mode(phone, mode, *args):
            self.current = {"phone": phone, "mode": mode}
            return dict(self.current)

        def release(phone):
            self.current = {k: v for k, v in self.current.items() if k not in ("held_by", "held_at")}
            return dict(self.current)

        patches = [
            mock.patch.object(store, "get_conversation", side_effect=lambda phone: dict(self.current)),
            mock.patch.object(store, "set_mode", side_effect=set_mode),
            mock.patch.object(store, "hold", side_effect=lambda phone, by: update(held_by=by, held_at=WHEN)),
            mock.patch.object(store, "release", side_effect=release),
            mock.patch.object(store, "save_message", side_effect=save_message),
            mock.patch.object(realtime, "publish"),
            mock.patch.object(realtime, "announce_conversation"),
        ]
        self.mocks = {patch.attribute: patch.start() for patch in patches}
        self.addCleanup(mock.patch.stopall)

    def change(self, mode: str, **extra) -> dict:
        body = {"phone": PHONE, "mode": mode, **extra}
        return put_control.handler(inbox.caller(body=json.dumps(body)), None)

    def test_taking_it_keeps_the_agent_and_stores_who_and_when(self):
        response = self.change("assistant", taken=True)
        self.assertEqual(response["statusCode"], 200)
        data = json.loads(response["body"])["data"]
        self.assertEqual((data["mode"], data["takenBy"], data["takenAt"]), ("assistant", "ana@example.com", WHEN))
        self.mocks["set_mode"].assert_not_called()
        [notice] = self.saved
        self.assertEqual(notice["payload"], {"kind": "conversation_taken", "by": "ana@example.com"})
        self.assertEqual(notice["message"], "ana@example.com tomó la conversación; el Agente IA sigue respondiendo")
        self.mocks["publish"].assert_any_call(PHONE, realtime.CONVERSATION_EVENT, payload=notice, message=notice["message"])

    def test_releasing_clears_it_with_a_notice(self):
        self.current.update(held_by="ana@example.com", held_at=WHEN)
        data = json.loads(self.change("assistant", taken=False)["body"])["data"]
        self.assertEqual((data["takenBy"], data["takenAt"]), (None, None))
        [notice] = self.saved
        self.assertEqual(notice["payload"]["kind"], "conversation_released")
        self.assertEqual(notice["message"], "ana@example.com soltó la conversación")

    def test_assistant_without_taken_also_releases(self):
        self.current.update(held_by="ana@example.com", held_at=WHEN)
        data = json.loads(self.change("assistant")["body"])["data"]
        self.assertIsNone(data["takenBy"])
        self.assertEqual(self.saved[0]["payload"]["kind"], "conversation_released")

    def test_nothing_to_release_writes_no_notice(self):
        self.change("assistant", taken=False)
        self.assertEqual(self.saved, [])

    def test_taking_it_again_by_the_same_person_writes_no_second_notice(self):
        self.change("assistant", taken=True)
        self.change("assistant", taken=True)
        self.assertEqual(len(self.saved), 1)

    def test_switching_to_a_person_clears_the_hold_and_keeps_the_takeover_notice(self):
        self.current.update(held_by="ana@example.com", held_at=WHEN)
        data = json.loads(self.change("human", taken=True)["body"])["data"]
        self.assertEqual((data["mode"], data["takenBy"]), ("human", None))
        self.mocks["hold"].assert_not_called()
        self.assertEqual([notice["payload"]["kind"] for notice in self.saved], ["human_takeover"])

    def test_handing_back_to_the_agent_while_taken_is_requested(self):
        self.current = {"phone": PHONE, "mode": "human"}
        data = json.loads(self.change("assistant", taken=True)["body"])["data"]
        self.assertEqual((data["mode"], data["takenBy"]), ("assistant", "ana@example.com"))
        self.assertEqual([notice["payload"]["kind"] for notice in self.saved], ["assistant_resumed", "conversation_taken"])

    def test_taken_must_be_a_boolean(self):
        self.assertEqual(self.change("assistant", taken="yes")["statusCode"], 422)

    def test_the_same_permission_as_before(self):
        with mock.patch.object(http, "is_allowed", return_value=False) as allowed:
            self.assertEqual(self.change("assistant", taken=True)["statusCode"], 403)
        self.assertEqual(allowed.call_args.args[1], "whatsapp.agent_toggle")


class AgentMessageTest(unittest.TestCase):
    def setUp(self):
        self.conversation = {"phone": PHONE, "mode": "assistant", "held_by": "ana@example.com", "held_at": WHEN, "name": "Camila"}
        self.saved = []

        def save_message(phone, direction, message_type, text="", **extra):
            item = {"phone": phone, "date": WHEN, "direction": direction, "type": message_type, "message": text, **extra}
            self.saved.append(item)
            return item

        patches = [
            mock.patch.object(store, "get_conversation", side_effect=lambda phone: dict(self.conversation)),
            mock.patch.object(store, "window_open", return_value=True),
            mock.patch.object(store, "save_message", side_effect=save_message),
            mock.patch.object(store, "touch_conversation", return_value={"phone": PHONE}),
            mock.patch.object(messaging, "send_text", return_value="wamid.team"),
            mock.patch.object(support.config, "default_phone_prefix", return_value="56"),
            mock.patch.object(realtime, "announce_message"),
            mock.patch.object(agent, "JOBS_QUEUE_URL", "https://sqs/agent-jobs.fifo"),
            mock.patch.object(agent, "enabled", return_value=True),
            mock.patch.object(agent, "take_turn", return_value=True),
            mock.patch.object(agent, "enqueue"),
            mock.patch.object(agent, "resolve_session", return_value={"session_id": "wa-session", "memory": True}),
        ]
        self.mocks = {patch.attribute: patch.start() for patch in patches}
        self.addCleanup(mock.patch.stopall)

    def post(self, body: dict) -> dict:
        response = agent_message.handler(inbox.caller(body=json.dumps(body)), None)
        parsed = json.loads(response["body"]) if response.get("body") else {}
        return {"status": response["statusCode"], "body": parsed}

    def refused(self, code: str, status: int = 409):
        result = self.post({"phone": PHONE, "text": "Hola"})
        self.assertEqual(result["status"], status, result)
        self.assertIn(code, json.dumps(result["body"]))
        self.mocks["send_text"].assert_not_called()
        self.mocks["enqueue"].assert_not_called()

    def test_sends_the_text_as_a_team_message_and_queues_it_for_the_agent(self):
        result = self.post({"phone": PHONE, "text": "  Confirma el pedido 123  "})
        self.assertEqual(result["status"], 200)
        self.mocks["send_text"].assert_called_once_with(PHONE, "Confirma el pedido 123")
        [sent] = self.saved
        self.assertEqual((sent["direction"], sent["sent_by"], sent["sent_by_name"]), (store.OUTBOUND, "human", "ana@example.com"))
        self.assertEqual(result["body"]["data"]["message"], "Confirma el pedido 123")
        self.mocks["announce_message"].assert_called_once()
        job = self.mocks["enqueue"].call_args.args[0]
        self.assertEqual(job["source"], "team")
        self.assertEqual(job["text"], "Confirma el pedido 123")
        self.assertEqual(job["phone"], PHONE)
        self.assertEqual(job["message_id"], "wamid.team")
        self.assertEqual(job["session_id"], "wa-session")
        self.assertEqual(job["actor_id"], agent.actor_id(PHONE))
        self.assertEqual(job["user_name"], "Camila")

    def test_a_team_turn_does_not_count_against_the_customer_hourly_limit(self):
        self.post({"phone": PHONE, "text": "Hola"})
        self.mocks["take_turn"].assert_not_called()

    def test_the_conversation_must_exist(self):
        self.conversation = {}
        self.refused("NOT_FOUND", 404)

    def test_the_conversation_must_be_with_the_agent(self):
        self.conversation["mode"] = "human"
        self.refused("NOT_ASSISTANT")

    def test_the_conversation_must_be_taken(self):
        del self.conversation["held_at"]
        self.refused("NOT_TAKEN")

    def test_the_window_must_be_open(self):
        self.mocks["window_open"].return_value = False
        self.refused("WINDOW_CLOSED")

    def test_the_agent_must_be_enabled(self):
        self.mocks["enabled"].return_value = False
        self.refused("AGENT_DISABLED")

    def test_the_text_is_required_and_limited(self):
        for body in ({"phone": PHONE}, {"phone": PHONE, "text": "   "}, {"phone": PHONE, "text": "x" * 4097}, {"text": "hi"}):
            self.assertEqual(self.post(body)["status"], 422, body)
        self.assertEqual(self.post({"phone": PHONE, "text": "x" * 4096})["status"], 200)

    def test_needs_the_reply_permission(self):
        with mock.patch.object(http, "is_allowed", return_value=False) as allowed:
            self.assertEqual(self.post({"phone": PHONE, "text": "Hola"})["status"], 403)
        self.assertEqual(allowed.call_args.args[1], "whatsapp.reply")

    def test_a_whatsapp_rejection_queues_nothing(self):
        self.mocks["send_text"].side_effect = inbox.client_error("Boom")
        self.assertEqual(self.post({"phone": PHONE, "text": "Hola"})["status"], 502)
        self.mocks["enqueue"].assert_not_called()

    def test_a_queue_failure_after_sending_is_reported(self):
        self.mocks["enqueue"].side_effect = RuntimeError("SQS down")
        result = self.post({"phone": PHONE, "text": "Hola"})
        self.assertEqual(result["status"], 502)
        self.assertIn("AGENT_QUEUE_ERROR", json.dumps(result["body"]))


class IdleChoiceTest(unittest.TestCase):
    """A customer writes to a conversation left with a person, after a quiet period."""

    def setUp(self):
        support.WsHandlerTest.setUp(self)
        self.mocks["auto_reply_message"].return_value = ""
        self.conversation = {"phone": PHONE, "mode": "human", "last_message_at": "2026-10-01T08:00:00.000+00:00"}
        self.timeout = 60
        patches = [
            mock.patch.object(agent_settings, "human_timeout_minutes", side_effect=lambda: self.timeout),
            mock.patch.object(agent, "JOBS_QUEUE_URL", "https://sqs/agent-jobs.fifo"),
            mock.patch.object(agent, "enabled", return_value=True),
            mock.patch.object(agent, "take_turn", return_value=True),
            mock.patch.object(agent, "enqueue"),
            mock.patch.object(agent, "resolve_session", return_value={"session_id": "wa-session", "memory": True}),
            mock.patch.object(messaging, "send_buttons", return_value="wamid.buttons"),
            mock.patch.object(store, "claim_pending_choice", return_value={"phone": PHONE}),
            mock.patch.object(store, "resolve_pending_choice", return_value={}),
            mock.patch.object(store, "save_notice", side_effect=lambda phone, kind, by, text: {"kind": kind, "text": text}),
            mock.patch.object(realtime, "announce_conversation"),
        ]
        self.mocks.update({patch.attribute: patch.start() for patch in patches})

    def write(self, body="Hola", message_id="wamid.1"):
        ws_handler.handler(support.sns_event(support.text_message(body, message_id)), None)

    def tap(self, button_id: str, message_id: str = "wamid.2"):
        message = {
            "from": PHONE,
            "id": message_id,
            "type": "interactive",
            "interactive": {"type": "button_reply", "button_reply": {"id": button_id, "title": "x"}},
        }
        ws_handler.handler(support.sns_event(message), None)

    def notices(self) -> list[str]:
        return [call.args[1] for call in self.mocks["save_notice"].call_args_list]

    def test_asks_after_the_timeout_with_buttons_and_does_not_queue_the_agent(self):
        self.write("Hola, sigo aquí")
        self.mocks["send_buttons"].assert_called_once_with(
            PHONE,
            "Hace un rato que no conversamos. ¿Con quién prefieres seguir?",
            [{"id": "choose_assistant", "title": "Asistente virtual"}, {"id": "choose_person", "title": "Una persona"}],
            "arn:phone",
        )
        pending = self.mocks["claim_pending_choice"].call_args.args[1]
        self.assertEqual((pending["message_id"], pending["text"]), ("wamid.1", "Hola, sigo aquí"))
        self.mocks["enqueue"].assert_not_called()
        self.assertEqual(self.notices(), ["choice_asked"])
        self.assertEqual([item["direction"] for item in self.saved], [store.INBOUND, store.OUTBOUND])
        self.assertEqual(self.saved[1]["type"], "interactive")
        self.mocks["publish"].assert_any_call(PHONE, realtime.CONTROL_CHANGED, payload=store.conversation_view(self.conversation))

    def test_no_question_within_the_timeout(self):
        self.conversation["last_message_at"] = "2026-10-01T09:30:00.000+00:00"
        self.write()
        self.mocks["send_buttons"].assert_not_called()
        self.mocks["enqueue"].assert_not_called()

    def test_timeout_zero_changes_nothing(self):
        self.timeout = 0
        self.write()
        self.mocks["send_buttons"].assert_not_called()
        self.mocks["enqueue"].assert_not_called()
        self.assertEqual(len(self.saved), 1)

    def test_an_assistant_conversation_is_never_asked(self):
        self.conversation["mode"] = "assistant"
        self.write()
        self.mocks["send_buttons"].assert_not_called()
        self.assertEqual(self.mocks["enqueue"].call_args.args[0]["text"], "Hola")

    def test_a_question_already_pending_is_not_repeated(self):
        self.conversation["pending_choice"] = True
        self.write("otra cosa")
        self.mocks["send_buttons"].assert_not_called()
        self.mocks["claim_pending_choice"].assert_not_called()

    def test_a_failed_question_is_undone_and_leaves_the_person_in_charge(self):
        self.mocks["send_buttons"].side_effect = RuntimeError("WhatsApp down")
        self.write()
        self.mocks["resolve_pending_choice"].assert_called_once_with(PHONE, assistant=False)
        self.mocks["enqueue"].assert_not_called()

    def test_choosing_the_assistant_answers_the_message_that_triggered_the_question(self):
        self.conversation["pending_choice"] = True
        self.mocks["resolve_pending_choice"].return_value = {"message_id": "wamid.1", "text": "Hola, sigo aquí", "name": "Camila"}
        self.tap("choose_assistant")
        self.mocks["resolve_pending_choice"].assert_called_once_with(PHONE, assistant=True)
        job = self.mocks["enqueue"].call_args.args[0]
        self.assertEqual((job["message_id"], job["text"], job["user_name"]), ("wamid.1", "Hola, sigo aquí", "Camila"))
        self.assertEqual(self.notices(), ["assistant_resumed"])
        self.assertEqual(self.mocks["save_notice"].call_args.args[3], "El cliente volvió con el Agente IA")

    def test_choosing_the_person_acknowledges_and_stays_human(self):
        self.conversation["pending_choice"] = True
        self.tap("choose_person")
        self.mocks["resolve_pending_choice"].assert_called_once_with(PHONE, assistant=False)
        self.mocks["send_text"].assert_called_once_with(PHONE, "Listo, te seguirá atendiendo una persona.", "arn:phone")
        self.mocks["enqueue"].assert_not_called()
        self.assertEqual(self.notices(), ["choice_person"])

    def test_free_text_while_pending_means_the_person(self):
        self.conversation["pending_choice"] = True
        self.write("Necesito hablar del pedido")
        self.mocks["resolve_pending_choice"].assert_called_once_with(PHONE, assistant=False)
        self.mocks["enqueue"].assert_not_called()
        self.mocks["send_text"].assert_not_called()
        self.assertEqual(self.saved[0]["message"], "Necesito hablar del pedido")

    def test_a_lost_race_on_the_answer_does_nothing(self):
        self.conversation["pending_choice"] = True
        self.mocks["resolve_pending_choice"].return_value = None
        self.tap("choose_assistant")
        self.mocks["enqueue"].assert_not_called()
        self.assertEqual(self.notices(), [])

    def test_a_forged_button_changes_nothing_when_no_question_is_pending(self):
        self.timeout = 0
        self.tap("choose_assistant")
        self.mocks["resolve_pending_choice"].assert_not_called()
        self.mocks["enqueue"].assert_not_called()
        self.assertEqual(self.notices(), [])

    def test_a_forged_button_in_assistant_mode_is_plain_text_for_the_agent(self):
        self.conversation["mode"] = "assistant"
        self.tap("choose_person")
        self.mocks["resolve_pending_choice"].assert_not_called()
        self.assertEqual(self.mocks["enqueue"].call_args.args[0]["text"], "x")

    def test_a_reaction_never_asks(self):
        message = {"from": PHONE, "id": "wamid.r", "type": "reaction", "reaction": {"message_id": "wamid.0", "emoji": "x"}}
        ws_handler.handler(support.sns_event(message), None)
        self.mocks["send_buttons"].assert_not_called()


if __name__ == "__main__":
    unittest.main()
