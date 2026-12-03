"""The conversation the agent did not take part in reaches its next turn.

common.whatsapp.agent.recent_activity picks it from the stored messages, and
agent-worker sends it with the turn. No AWS call.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import json
import unittest
from unittest import mock

import test_agent as support

agent = support.agent
store = support.store
agent_worker = support.agent_worker
PHONE = support.PHONE


def msg(date, direction, text, sent_by=None, type_="text"):
    item = {"phone": PHONE, "date": date, "direction": direction, "type": type_, "message": text}
    if sent_by:
        item["sent_by"] = sent_by
    return item


# Oldest first, as store.list_messages returns them.
HISTORY = [
    msg("2026-11-05T10:00:00.000+00:00", "inbound", "hello"),
    msg("2026-11-05T10:00:05.000+00:00", "outbound", "Hello, how can I help?", sent_by="agent"),
    msg("2026-11-05T11:00:00.000+00:00", "outbound", "Your order 4821 was shipped", sent_by="human", type_="template"),
    msg("2026-11-05T11:01:00.000+00:00", "internal", "Someone took the conversation", type_="event"),
    msg("2026-11-05T11:02:00.000+00:00", "outbound", "I am writing about your order", sent_by="human"),
    msg("2026-11-05T11:03:00.000+00:00", "inbound", "ok thanks"),
]


class RecentActivityTest(unittest.TestCase):
    def test_everything_after_the_agents_last_answer_oldest_first(self):
        self.assertEqual(
            agent.recent_activity(HISTORY),
            [
                {"date": "2026-11-05T10:00:05.000+00:00", "from": "agent", "text": "Hello, how can I help?"},
                {"date": "2026-11-05T11:00:00.000+00:00", "from": "template", "text": "Your order 4821 was shipped"},
                {"date": "2026-11-05T11:02:00.000+00:00", "from": "team", "text": "I am writing about your order"},
                {"date": "2026-11-05T11:03:00.000+00:00", "from": "user", "text": "ok thanks"},
            ],
        )

    def test_only_its_last_answer_when_the_agent_answered_last(self):
        self.assertEqual([i["from"] for i in agent.recent_activity(HISTORY[:2])], ["agent"])

    def test_the_last_answer_joins_its_messages_and_is_cut(self):
        history = [
            msg("2026-11-05T10:00:00.000+00:00", "inbound", "summary"),
            msg("2026-11-05T10:00:05.000+00:00", "outbound", "y" * 2000, sent_by="agent"),
            msg("2026-11-05T10:00:06.000+00:00", "outbound", "Which one do you want?", sent_by="agent"),
        ]
        [last] = agent.recent_activity(history)
        self.assertEqual(last["from"], "agent")
        self.assertEqual(len(last["text"]), agent.LAST_ANSWER_MAX_CHARS)

    def test_a_conversation_the_agent_never_answered_gives_its_last_messages(self):
        history = [msg(f"2026-11-05T09:{i:02d}:00.000+00:00", "inbound", f"m{i}") for i in range(20)]
        activity = agent.recent_activity(history)
        self.assertEqual(len(activity), agent.RECENT_ACTIVITY_LIMIT)
        self.assertEqual(activity[-1]["text"], "m19")

    def test_auto_replies_count_and_long_texts_are_cut(self):
        history = [
            msg("2026-11-05T09:00:00.000+00:00", "outbound", "We received many messages", sent_by="assistant"),
            msg("2026-11-05T09:01:00.000+00:00", "outbound", "x" * 2000, sent_by="human", type_="template"),
        ]
        activity = agent.recent_activity(history)
        self.assertEqual(activity[0]["from"], "auto_reply")
        self.assertEqual(len(activity[1]["text"]), agent.RECENT_ACTIVITY_MAX_CHARS)


class WorkerSendsRecentActivityTest(unittest.TestCase):
    def setUp(self):
        self.client = mock.MagicMock()
        self.client.invoke_agent_runtime.return_value = {
            "response": mock.MagicMock(read=lambda: json.dumps({"status": "ok", "response": "ok"}).encode())
        }
        patches = [
            mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"),
            mock.patch.object(agent_worker, "_client", return_value=self.client),
        ]
        for patcher in patches:
            patcher.start()
        self.addCleanup(mock.patch.stopall)
        self.mode("window")

    def mode(self, mode):
        patcher = mock.patch.object(agent.agent_settings, "read", return_value=support.settings(mode=mode))
        patcher.start()
        self.addCleanup(patcher.stop)

    def sent_payload(self):
        return json.loads(self.client.invoke_agent_runtime.call_args.kwargs["payload"])

    def test_reads_the_messages_before_the_one_being_answered(self):
        with mock.patch.object(store, "find_message_key", return_value={"phone": PHONE, "date": "D-ANSWERED"}), \
             mock.patch.object(store, "list_messages", return_value=HISTORY) as list_messages:
            agent_worker.invoke_agent(support.job())
        list_messages.assert_called_once_with(PHONE, "D-ANSWERED")
        sent = self.sent_payload()
        self.assertEqual([item["from"] for item in sent["recent_activity"]], ["agent", "template", "team", "user"])

    def test_no_field_when_there_is_nothing_new(self):
        with mock.patch.object(store, "find_message_key", return_value=None), \
             mock.patch.object(store, "list_messages", return_value=HISTORY[:1]):
            agent_worker.invoke_agent(support.job())
        self.assertEqual([i["from"] for i in self.sent_payload()["recent_activity"]], ["user"])
        with mock.patch.object(store, "find_message_key", return_value=None), \
             mock.patch.object(store, "list_messages", return_value=[]):
            agent_worker.invoke_agent(support.job())
        self.assertNotIn("recent_activity", self.sent_payload())

    def test_a_read_failure_never_stops_the_turn(self):
        with mock.patch.object(store, "find_message_key", side_effect=RuntimeError("DynamoDB down")), \
             self.assertLogs(level="ERROR"):
            result = agent_worker.invoke_agent(support.job())
        self.assertEqual(result["status"], "ok")
        self.assertNotIn("recent_activity", self.sent_payload())

    def test_each_message_only_gets_what_the_agent_never_took_part_in(self):
        self.mode("each_message")
        with mock.patch.object(store, "find_message_key", return_value=None), \
             mock.patch.object(store, "list_messages", return_value=HISTORY):
            agent_worker.invoke_agent(support.job())
        self.assertEqual([i["from"] for i in self.sent_payload()["recent_activity"]], ["template", "team"])

    def test_without_memory_the_inbox_is_not_read_at_all(self):
        with mock.patch.object(store, "list_messages") as list_messages:
            agent_worker.invoke_agent(support.job(memory=False))
            self.mode("off")
            agent_worker.invoke_agent(support.job())
        list_messages.assert_not_called()
        self.assertNotIn("recent_activity", self.sent_payload())


if __name__ == "__main__":
    unittest.main()
