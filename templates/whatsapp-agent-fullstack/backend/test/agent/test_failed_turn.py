"""A failed turn leaves no trace in memory, and the turn log counts cached tokens."""
import json
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import mock

import support  # noqa: F401
from support import PHONE

from strands.types.exceptions import MaxTokensReachedException

from agent_core import memory, turn
from agent_core.config import AgentSettings

SINCE = datetime(2026, 11, 5, 15, 0, tzinfo=timezone.utc)
MEMORY_CONFIG = SimpleNamespace(memory_id="mem-1", actor_id="actor-1", session_id="session-1")
IDS = {"memoryId": "mem-1", "actorId": "actor-1", "sessionId": "session-1"}


def event(event_id: str, seconds: int) -> dict:
    return {"eventId": event_id, "eventTimestamp": SINCE + timedelta(seconds=seconds)}


class ForgetEventsTest(unittest.TestCase):
    def setUp(self):
        self.client = mock.MagicMock()
        patcher = mock.patch.object(memory, "_agentcore_client", return_value=self.client)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.manager = SimpleNamespace(config=MEMORY_CONFIG)

    def test_deletes_only_the_events_of_the_failed_turn(self):
        self.client.list_events.side_effect = [
            {"events": [event("old", -60), event("question", 1)], "nextToken": "t2"},
            {"events": [event("partial-answer", 3)]},
        ]
        self.assertEqual(memory.forget_events_since(self.manager, SINCE, "us-east-1"), 2)
        self.client.list_events.assert_called_with(**IDS, includePayloads=False, nextToken="t2")
        self.assertEqual(
            [c.kwargs for c in self.client.delete_event.call_args_list],
            [{**IDS, "eventId": "question"}, {**IDS, "eventId": "partial-answer"}],
        )

    def test_a_listing_failure_deletes_nothing_and_does_not_raise(self):
        self.client.list_events.side_effect = RuntimeError("throttled")
        with self.assertLogs("agent_core.memory", level="ERROR"):
            self.assertEqual(memory.forget_events_since(self.manager, SINCE, "us-east-1"), 0)
        self.client.delete_event.assert_not_called()

    def test_one_delete_failure_does_not_stop_the_others(self):
        self.client.list_events.return_value = {"events": [event("a", 1), event("b", 2)]}
        self.client.delete_event.side_effect = [RuntimeError("denied"), {}]
        with self.assertLogs("agent_core.memory", level="ERROR"):
            self.assertEqual(memory.forget_events_since(self.manager, SINCE, "us-east-1"), 1)

    def test_a_manager_without_config_deletes_nothing(self):
        self.assertEqual(memory.forget_events_since(SimpleNamespace(), SINCE, "us-east-1"), 0)
        self.client.list_events.assert_not_called()

    def test_turn_start_is_taken_a_little_early(self):
        before = datetime.now(timezone.utc)
        self.assertLessEqual(memory.turn_start(), before - memory.TURN_CLOCK_SKEW + timedelta(seconds=1))


def prepared_turn(agent, session_manager=object()) -> turn.PreparedTurn:
    request = turn.parse_request({"prompt": "hola", "actor_id": "a", "session_id": "s", "phone": PHONE})
    return turn.PreparedTurn(
        request=request,
        settings=AgentSettings(),
        agent=agent,
        tools=SimpleNamespace(handoff=None),
        checker=SimpleNamespace(leak_reason=lambda text: None),
        guard=SimpleNamespace(leak_reason=None),
        prompt="<user_message>hola</user_message>",
        session_manager=session_manager,
        region="us-east-1",
    )


class FailedTurnTest(unittest.TestCase):
    def run_with(self, prepared):
        with mock.patch.object(turn, "prepare_turn", return_value=prepared), mock.patch.object(
            turn, "forget_events_since", return_value=3
        ) as forget, self.assertLogs("agent_core.turn", level="INFO") as logs:
            response = turn.run_turn({"prompt": "hola", "phone": PHONE})
        record = json.loads([line for line in logs.output if "agent_turn" in line][0].split(":", 2)[2])
        return response, forget, record

    def test_a_model_failure_forgets_what_the_turn_stored(self):
        prepared = prepared_turn(mock.MagicMock(side_effect=RuntimeError("Bedrock down")))
        response, forget, record = self.run_with(prepared)
        self.assertEqual(response["status"], turn.STATUS_ERROR)
        forget.assert_called_once()
        self.assertIs(forget.call_args.args[0], prepared.session_manager)
        self.assertEqual(record["forgotten_events"], 3)

    def test_an_answer_too_long_is_forgotten_too(self):
        prepared = prepared_turn(mock.MagicMock(side_effect=MaxTokensReachedException("too long")))
        response, forget, _ = self.run_with(prepared)
        self.assertEqual(response["response"], turn.TOO_BROAD_MESSAGE)
        forget.assert_called_once()

    def test_without_memory_there_is_nothing_to_forget(self):
        prepared = prepared_turn(mock.MagicMock(side_effect=RuntimeError("down")), session_manager=None)
        _, forget, record = self.run_with(prepared)
        forget.assert_not_called()
        self.assertNotIn("forgotten_events", record)

    def test_a_good_turn_forgets_nothing(self):
        result = SimpleNamespace(
            message={"content": [{"text": "Listo"}]},
            metrics=SimpleNamespace(accumulated_usage={"inputTokens": 4, "outputTokens": 20}),
        )
        response, forget, _ = self.run_with(prepared_turn(mock.MagicMock(return_value=result)))
        self.assertEqual(response["status"], turn.STATUS_OK)
        forget.assert_not_called()


class CacheTokensTest(unittest.TestCase):
    def test_usage_keeps_the_cache_counts(self):
        result = SimpleNamespace(
            metrics=SimpleNamespace(
                accumulated_usage={
                    "inputTokens": 4,
                    "outputTokens": 138,
                    "totalTokens": 142,
                    "cacheReadInputTokens": 5210,
                    "cacheWriteInputTokens": 0,
                }
            )
        )
        self.assertEqual(
            turn._usage(result),
            {"inputTokens": 4, "outputTokens": 138, "cacheReadInputTokens": 5210, "cacheWriteInputTokens": 0},
        )

    def test_usage_without_cache_counts_stays_as_before(self):
        result = SimpleNamespace(metrics=SimpleNamespace(accumulated_usage={"inputTokens": 1, "outputTokens": 2}))
        self.assertEqual(turn._usage(result), {"inputTokens": 1, "outputTokens": 2})

    def test_turn_log_has_the_cache_counts(self):
        request = turn.parse_request({"prompt": "x", "actor_id": "a"})
        response = turn.make_response(
            turn.STATUS_OK, "ok", usage={"inputTokens": 4, "outputTokens": 9, "cacheReadInputTokens": 5210}
        )
        with self.assertLogs("agent_core.turn", level="INFO") as logs:
            turn.log_turn(request, response, 0.0)
        record = json.loads(logs.output[0].split(":", 2)[2])
        self.assertEqual(record["cache_read_tokens"], 5210)
        self.assertIsNone(record["cache_write_tokens"])


if __name__ == "__main__":
    unittest.main()
