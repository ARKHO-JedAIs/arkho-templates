"""Unit tests of the AI agent wiring: the agent helpers (sessions, limit, queue) and agent-worker.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import io
import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

import chat_support as support
from chat_support import CHAT, USER, agent, media, realtime, store

agent_worker = support.load_lambda("chat", "agent-worker")

NOW = datetime(2026, 10, 1, 14, 30, tzinfo=timezone.utc)
SESSION = "web-" + "a" * 24 + "-20261001143000"


def settings(mode="window", minutes=60, limit_enabled=True, per_hour=30) -> dict:
    return {
        "memory": {"mode": mode, "minutes": minutes},
        "rateLimit": {"enabled": limit_enabled, "perHour": per_hour},
    }


def client_error(code: str) -> Exception:
    error = agent.ClientError(code)
    error.response = {"Error": {"Code": code, "Message": code}}
    return error


def conditional_failed() -> Exception:
    return client_error("ConditionalCheckFailedException")


def job(**extra) -> dict:
    return {
        "user_id": USER,
        "chat_id": CHAT,
        "message_ids": ["m-1"],
        "text": "Hola, ¿tienen despacho?",
        "attachments": [],
        "user_name": "Ana",
        "session_id": SESSION,
        "memory": True,
        "actor_id": agent.actor_id(USER),
        **extra,
    }


def sqs_event(body: dict) -> dict:
    return {"Records": [{"messageId": "m-1", "body": json.dumps(body)}]}


class AgentHelpersTest(unittest.TestCase):
    def setUp(self):
        self.table = mock.MagicMock()
        patcher = mock.patch.object(store, "conversations_table", self.table)
        patcher.start()
        self.addCleanup(mock.patch.stopall)

    def read_settings(self, **values):
        patcher = mock.patch.object(agent.agent_settings, "read", return_value=settings(**values))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_a_window_session_starts_clean_after_the_user_was_silent(self):
        self.read_settings(mode="window", minutes=30)
        session = agent.resolve_session(USER, CHAT, "m-1", NOW)
        self.assertEqual(session["session_id"], f"{agent._session_base(USER, CHAT)}-20261001143000")
        self.assertTrue(session["memory"])
        self.assertGreaterEqual(len(session["session_id"]), 33)
        self.assertNotIn(USER, session["session_id"])
        kwargs = self.table.update_item.call_args.kwargs
        self.assertEqual(kwargs["Key"], {"user_id": USER, "chat_id": CHAT})
        self.assertEqual(kwargs["ExpressionAttributeValues"][":cutoff"], int(NOW.timestamp()) - 30 * 60)
        self.assertIn("attribute_not_exists(#at) OR #at < :cutoff", kwargs["ConditionExpression"])

    def test_a_window_session_continues_while_the_user_keeps_writing(self):
        self.read_settings(mode="window", minutes=30)
        self.table.update_item.side_effect = [
            conditional_failed(),
            {"Attributes": {"agent_session_id": "web-current-session"}},
        ]
        session = agent.resolve_session(USER, CHAT, "m-2", NOW + timedelta(minutes=10))
        self.assertEqual(session, {"session_id": "web-current-session", "memory": True})

    def test_each_message_gets_its_own_clean_session(self):
        self.read_settings(mode="each_message")
        first = agent.resolve_session(USER, CHAT, "m-1", NOW)
        second = agent.resolve_session(USER, CHAT, "m-2", NOW)
        self.assertNotEqual(first["session_id"], second["session_id"])
        self.assertEqual(first["session_id"], agent.resolve_session(USER, CHAT, "m-1", NOW)["session_id"])
        self.assertTrue(first["memory"])
        self.table.update_item.assert_not_called()

    def test_no_memory_turns_off_memory_for_the_turn(self):
        self.read_settings(mode="off")
        session = agent.resolve_session(USER, CHAT, "m-1", NOW)
        self.assertFalse(session["memory"])
        self.assertGreaterEqual(len(session["session_id"]), 33)

    def test_two_chats_never_share_a_session(self):
        self.read_settings(mode="each_message")
        other = "d0ffee00-1111-4222-8333-444455556666"
        self.assertNotEqual(
            agent.resolve_session(USER, CHAT, "m-1", NOW)["session_id"], agent.resolve_session(USER, other, "m-1", NOW)["session_id"]
        )

    def test_actor_id_is_stable_per_user_and_hides_the_user(self):
        self.assertEqual(agent.actor_id(USER), agent.actor_id(USER))
        self.assertNotIn(USER, agent.actor_id(USER))
        self.assertNotEqual(agent.actor_id(USER), agent.actor_id(support.OTHER_USER))

    def test_take_turn_counts_per_user_within_the_hour(self):
        self.read_settings()
        self.assertTrue(agent.take_turn(USER, NOW))
        kwargs = self.table.update_item.call_args.kwargs
        self.assertEqual(kwargs["Key"], {"user_id": USER, "chat_id": store.PROFILE_KEY})
        self.assertEqual(kwargs["ConditionExpression"], "#hour = :hour AND #turns < :limit")
        self.assertEqual(kwargs["ExpressionAttributeValues"][":hour"], "2026100114")

    def test_take_turn_starts_a_new_hour(self):
        self.read_settings()
        self.table.update_item.side_effect = [conditional_failed(), {}]
        self.assertTrue(agent.take_turn(USER, NOW))
        self.assertIn("SET #hour = :hour, #turns = :one", self.table.update_item.call_args.kwargs["UpdateExpression"])

    def test_take_turn_refuses_over_the_limit(self):
        self.read_settings(per_hour=5)
        self.table.update_item.side_effect = conditional_failed()
        self.assertFalse(agent.take_turn(USER, NOW))
        self.assertEqual(self.table.update_item.call_args_list[0].kwargs["ExpressionAttributeValues"][":limit"], 5)

    def test_without_a_limit_every_turn_is_allowed_and_nothing_is_counted(self):
        self.read_settings(limit_enabled=False)
        self.table.update_item.side_effect = conditional_failed()
        self.assertTrue(agent.take_turn(USER, NOW))
        self.table.update_item.assert_not_called()

    def test_build_job_carries_the_messages_the_session_and_the_actor(self):
        self.read_settings(mode="each_message")
        built = agent.build_job(USER, CHAT, [{"message_id": "m-1"}, {"message_id": "m-2"}], "Hola", [{"key": "k"}], "Ana")
        self.assertEqual(built["message_ids"], ["m-1", "m-2"])
        self.assertEqual((built["user_id"], built["chat_id"], built["user_name"]), (USER, CHAT, "Ana"))
        self.assertEqual(built["actor_id"], agent.actor_id(USER))
        self.assertGreaterEqual(len(built["session_id"]), 33)

    def test_enqueue_groups_by_chat_and_dedupes_by_message(self):
        sqs = mock.MagicMock()
        with mock.patch.object(agent, "_client", return_value=sqs), mock.patch.object(agent, "JOBS_QUEUE_URL", "https://sqs/q.fifo"):
            agent.enqueue(job())
            agent.enqueue(job())
            agent.enqueue(job(chat_id="d0ffee00-1111-4222-8333-444455556666"))
        first, second, third = (call.kwargs for call in sqs.send_message.call_args_list)
        self.assertEqual(first["QueueUrl"], "https://sqs/q.fifo")
        self.assertEqual(first["MessageGroupId"], second["MessageGroupId"])
        self.assertEqual(first["MessageDeduplicationId"], second["MessageDeduplicationId"])
        self.assertNotEqual(first["MessageGroupId"], third["MessageGroupId"])
        self.assertNotIn(USER, first["MessageGroupId"])
        self.assertEqual(json.loads(first["MessageBody"])["text"], "Hola, ¿tienen despacho?")

    def test_enabled_reads_the_switch_and_treats_errors_as_off(self):
        ssm = mock.MagicMock()
        ssm.get_parameter.return_value = {"Parameter": {"Value": json.dumps({"enabled": False})}}
        with mock.patch.object(agent, "_client", return_value=ssm), mock.patch.object(agent, "PROMPT_PARAMETER_NAME", "/p"):
            agent._enabled_cache.update(until=0.0)
            self.assertFalse(agent.enabled())
            ssm.get_parameter.side_effect = RuntimeError("throttled")
            agent._enabled_cache.update(until=0.0)
            self.assertFalse(agent.enabled())
            ssm.get_parameter.side_effect = None
            ssm.get_parameter.return_value = {"Parameter": {"Value": json.dumps({"enabled": True})}}
            agent._enabled_cache.update(until=0.0)
            self.assertTrue(agent.enabled())
        agent._enabled_cache.update(until=0.0, value=True)

    def test_the_web_never_sees_the_agent_counters(self):
        view = store.conversation_view({"user_id": USER, "chat_id": CHAT, "agent_session_id": "s", "agent_session_at": 1})
        self.assertEqual(set(view), {"id", "title", "lastMessage", "lastMessageAt", "unread"})


class AgentWorkerTest(unittest.TestCase):
    def setUp(self):
        self.saved = []

        def save_message(user_id, chat_id, role, message_type, text="", **extra):
            item = {
                "user_id": user_id,
                "chat_id": chat_id,
                "role": role,
                "message_id": f"a-{len(self.saved) + 1}",
                "date": "2026-10-01T14:30:00.000+00:00",
                "type": message_type,
                "message": text,
                "status": "sent",
                **extra,
            }
            self.saved.append(item)
            return item

        self.result = {"status": "ok", "response": "Sí, despachamos a todo Chile.", "usage": {"inputTokens": 10}}
        patches = [
            mock.patch.object(store, "save_message", side_effect=save_message),
            mock.patch.object(store, "touch_conversation"),
            mock.patch.object(store, "mark_message", return_value=None),
            mock.patch.object(store, "set_title_if_default"),
            mock.patch.object(realtime, "announce_message"),
            mock.patch.object(realtime, "announce_typing"),
            mock.patch.object(realtime, "announce_failed"),
            mock.patch.object(agent_worker.usage, "record"),
            mock.patch.object(agent_worker.voice, "enabled", return_value=False),
            mock.patch.object(agent_worker.vision, "enabled", return_value=False),
            mock.patch.object(agent_worker, "wants_audio_reply", return_value=False),
            mock.patch.object(agent_worker, "invoke_agent", side_effect=lambda current: self.result),
        ]
        self.mocks = {p.attribute: p.start() for p in patches}
        self.addCleanup(mock.patch.stopall)

    def run_job(self, **extra):
        return agent_worker.process(job(**extra))

    def test_ok_stores_and_announces_the_reply_as_the_agent(self):
        self.assertEqual(self.run_job(), "answered")
        self.assertEqual(self.saved[0]["role"], "agent")
        self.assertEqual(self.saved[0]["message"], "Sí, despachamos a todo Chile.")
        self.assertEqual((self.saved[0]["user_id"], self.saved[0]["chat_id"]), (USER, CHAT))
        self.mocks["announce_typing"].assert_called_once_with(USER, CHAT)
        self.mocks["announce_message"].assert_called_once()

    def test_the_agent_gets_the_web_channel_and_the_actor(self):
        sent = []
        self.mocks["invoke_agent"].side_effect = lambda current: sent.append(current) or self.result
        self.run_job()
        self.assertEqual(sent[0]["actor_id"], agent.actor_id(USER))

    def test_a_turn_is_recorded_with_its_outcome_and_tokens(self):
        self.run_job()
        turn = [call for call in self.mocks["record"].call_args_list if call.args[0] == agent_worker.usage.AGENT_TURN][0]
        self.assertEqual(turn.kwargs["outcome"], "answered")
        self.assertEqual(turn.kwargs["input_tokens"], 10)

    def test_a_blocked_answer_is_still_shown(self):
        self.result = {"status": "blocked", "response": "No puedo ayudar con eso.", "blocked_category": "injection"}
        self.assertEqual(self.run_job(), "blocked")
        self.assertEqual(self.saved[0]["message"], "No puedo ayudar con eso.")

    def test_an_agent_error_fails_the_message_without_technical_details(self):
        self.result = {"status": "error", "response": ""}
        self.assertEqual(self.run_job(), "failed")
        self.mocks["mark_message"].assert_called_once_with("m-1", status=store.FAILED)
        reason = self.mocks["announce_failed"].call_args.args[3]
        self.assertEqual(reason, agent.FAILED_REASON)
        self.assertEqual(self.saved, [])

    def test_an_agent_exception_fails_the_message_too(self):
        self.mocks["invoke_agent"].side_effect = RuntimeError("boom")
        self.assertEqual(self.run_job(), "failed")
        self.mocks["announce_failed"].assert_called_once_with(USER, CHAT, "m-1", agent.FAILED_REASON)

    def test_a_reply_that_cannot_be_stored_fails_the_message(self):
        self.mocks["save_message"].side_effect = RuntimeError("DynamoDB down")
        self.assertEqual(self.run_job(), "failed")
        self.mocks["announce_failed"].assert_called_once()

    def test_an_agent_switched_off_meanwhile_is_reported_to_the_user(self):
        self.result = {"status": "blocked", "response": "x", "blocked_category": agent_worker.AGENT_DISABLED}
        self.assertEqual(self.run_job(), "skipped_disabled")
        self.assertEqual(self.mocks["announce_failed"].call_args.args[3], agent_worker.AGENT_DISABLED_REASON)
        self.assertEqual(self.saved, [])

    def test_a_voice_note_is_transcribed_and_its_text_goes_to_the_agent(self):
        self.mocks["enabled"].return_value = False
        sent = []
        self.mocks["invoke_agent"].side_effect = lambda current: sent.append(current) or self.result
        audio = {"key": f"uploads/{USER}/{CHAT}/x.webm", "type": "audio", "contentType": "audio/webm", "messageId": "m-1"}
        with mock.patch.object(agent_worker.voice, "enabled", return_value=True), mock.patch.object(
            agent_worker.transcription, "transcribe", return_value="quiero un despacho"
        ):
            self.assertEqual(self.run_job(text="", attachments=[audio]), "answered")
        self.assertEqual(sent[0]["text"], "quiero un despacho")
        self.mocks["mark_message"].assert_any_call("m-1", transcript="quiero un despacho")

    def test_a_voice_note_nobody_can_understand_says_so(self):
        audio = {"key": f"uploads/{USER}/{CHAT}/x.webm", "type": "audio", "contentType": "audio/webm", "messageId": "m-1"}
        with mock.patch.object(agent_worker.voice, "enabled", return_value=True), mock.patch.object(
            agent_worker.transcription, "transcribe", return_value=""
        ):
            self.assertEqual(self.run_job(text="", attachments=[audio]), "audio_unreadable")
        self.mocks["invoke_agent"].assert_not_called()
        self.assertEqual(self.mocks["announce_failed"].call_args.args[3], agent.AUDIO_UNREADABLE_REASON)

    def test_an_audio_reply_follows_the_text_when_the_settings_ask_for_it(self):
        self.mocks["wants_audio_reply"].return_value = True
        with mock.patch.object(agent_worker.speech, "narrate", side_effect=lambda text: text), mock.patch.object(
            agent_worker.speech, "synthesize", return_value=b"mp3"
        ), mock.patch.object(media, "upload_reply", return_value=f"replies/{USER}/{CHAT}/r.mp3"):
            self.assertEqual(self.run_job(), "answered")
        self.assertEqual([item["type"] for item in self.saved], ["text", "audio"])
        self.assertEqual(self.saved[1]["media"]["key"], f"replies/{USER}/{CHAT}/r.mp3")

    def test_a_failing_audio_reply_never_fails_the_turn(self):
        self.mocks["wants_audio_reply"].return_value = True
        with mock.patch.object(agent_worker.speech, "narrate", side_effect=RuntimeError("Polly down")):
            self.assertEqual(self.run_job(), "answered")
        self.assertEqual([item["type"] for item in self.saved], ["text"])

    def test_handler_ignores_malformed_jobs(self):
        self.assertEqual(agent_worker.handler({"Records": [{"messageId": "x", "body": "not json"}]}, None), {"status": "processed"})
        agent_worker.handler(sqs_event({"user_id": USER}), None)
        self.mocks["invoke_agent"].assert_not_called()

    def test_handler_processes_a_valid_job(self):
        agent_worker.handler(sqs_event(job()), None)
        self.assertEqual(len(self.saved), 1)


class InvokeAgentTest(unittest.TestCase):
    def setUp(self):
        self.client = mock.MagicMock()
        patcher = mock.patch.object(agent_worker, "_client", return_value=self.client)
        patcher.start()
        self.addCleanup(mock.patch.stopall)

    def test_a_new_agent_build_opens_a_new_runtime_session_with_the_same_memory(self):
        self.client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        tag = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"), mock.patch.object(agent_worker, "AGENT_IMAGE_TAG", tag):
            agent_worker.invoke_agent(job())
        kwargs = self.client.invoke_agent_runtime.call_args.kwargs
        self.assertEqual(kwargs["runtimeSessionId"], f"{SESSION}-{tag[-12:]}")
        self.assertEqual(json.loads(kwargs["payload"].decode("utf-8"))["session_id"], SESSION)

    def test_the_runtime_session_stays_valid_in_every_memory_mode(self):
        tag = "sha256:" + "f" * 64
        with mock.patch.object(agent_worker, "AGENT_IMAGE_TAG", tag), mock.patch.object(
            store, "conversations_table", mock.MagicMock()
        ):
            for mode in ("window", "each_message", "off"):
                with mock.patch.object(agent.agent_settings, "read", return_value=settings(mode=mode)):
                    memory_session = agent.resolve_session(USER, CHAT, "m-9", NOW)["session_id"]
                runtime = agent_worker.runtime_session_id(memory_session)
                self.assertTrue(runtime.startswith(memory_session))
                self.assertTrue(33 <= len(runtime) <= 256)

    def test_without_an_image_tag_the_runtime_session_is_the_memory_session(self):
        with mock.patch.object(agent_worker, "AGENT_IMAGE_TAG", ""):
            self.assertEqual(agent_worker.runtime_session_id(SESSION), SESSION)

    def test_agentcore_gets_the_contract_payload_and_session(self):
        self.client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"):
            result = agent_worker.invoke_agent(job())
        self.assertEqual(result["response"], "Hola")
        kwargs = self.client.invoke_agent_runtime.call_args.kwargs
        self.assertEqual(kwargs["agentRuntimeArn"], "arn:runtime")
        self.assertEqual(kwargs["qualifier"], "DEFAULT")
        payload = json.loads(kwargs["payload"].decode("utf-8"))
        self.assertEqual(
            payload,
            {
                "prompt": "Hola, ¿tienen despacho?",
                "actor_id": agent.actor_id(USER),
                "session_id": SESSION,
                "memory": True,
                "channel": "web",
                "user_name": "Ana",
            },
        )

    def test_no_memory_is_forwarded_to_the_agent(self):
        self.client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"):
            agent_worker.invoke_agent(job(memory=False))
        payload = json.loads(self.client.invoke_agent_runtime.call_args.kwargs["payload"].decode("utf-8"))
        self.assertIs(payload["memory"], False)

    def test_agentcore_stream_takes_the_last_event(self):
        stream = b'data: {"status": "ok", "response": "parcial"}\n\ndata: {"status": "ok", "response": "final"}\n\n'
        self.client.invoke_agent_runtime.return_value = {"response": io.BytesIO(stream)}
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"):
            self.assertEqual(agent_worker.invoke_agent(job())["response"], "final")

    def test_lambda_variant_and_its_errors(self):
        self.client.invoke.return_value = {"Payload": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", ""), mock.patch.object(agent_worker, "AGENT_FUNCTION_NAME", "fn"):
            self.assertEqual(agent_worker.invoke_agent(job())["status"], "ok")
            self.assertEqual(self.client.invoke.call_args.kwargs["FunctionName"], "fn")
            self.client.invoke.return_value = {"Payload": io.BytesIO(b'{"errorMessage": "boom"}'), "FunctionError": "Unhandled"}
            with self.assertRaises(agent_worker.AgentFailed):
                agent_worker.invoke_agent(job())

    def test_a_non_json_answer_is_a_failure(self):
        self.client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b"<html>")}
        with mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"):
            with self.assertRaises(agent_worker.AgentFailed):
                agent_worker.invoke_agent(job())


if __name__ == "__main__":
    unittest.main()
