"""A long agent answer reaches WhatsApp in pieces it accepts (4096 characters at most).

Run from the backend root: python -m unittest discover -s test/python -v
"""
import unittest
from unittest import mock

import test_agent as support

agent_worker = support.agent_worker


class SplitTest(unittest.TestCase):
    def test_a_short_text_is_one_piece(self):
        self.assertEqual(agent_worker.split_message("hello"), ["hello"])
        self.assertEqual(agent_worker.split_message("   "), [])

    def test_a_long_text_is_cut_between_paragraphs(self):
        paragraphs = [f"Item {i}: " + "data " * 150 for i in range(12)]
        pieces = agent_worker.split_message("\n\n".join(paragraphs))
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(len(piece) <= agent_worker.MAX_TEXT_CHARS for piece in pieces))
        self.assertTrue(all(piece.startswith("Item ") for piece in pieces))
        self.assertEqual(" ".join(" ".join(pieces).split()), " ".join(" ".join(paragraphs).split()))

    def test_an_indented_list_keeps_its_indentation_in_every_piece(self):
        entries = [f"    *{i}.* ITEM {i}\n    " + "data " * 60 for i in range(1, 40)]
        pieces = agent_worker.split_message("\n\n".join(entries))
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(piece.startswith("    *") for piece in pieces[1:]))

    def test_a_text_without_breaks_is_still_cut(self):
        pieces = agent_worker.split_message("x" * 9000)
        self.assertEqual([len(p) for p in pieces], [4000, 4000, 1000])


class SendLongReplyTest(unittest.TestCase):
    def setUp(self):
        worker = support.AgentWorkerTest()
        worker.setUp()
        self.saved, self.mocks, self.result = worker.saved, worker.mocks, worker.result
        self.addCleanup(mock.patch.stopall)

    def test_each_piece_is_sent_and_stored(self):
        self.result["response"] = "\n\n".join(["paragraph " * 300] * 4)
        self.assertEqual(agent_worker.process(support.job()), "answered")
        sent = [call.args[1] for call in self.mocks["send_text"].call_args_list]
        self.assertGreater(len(sent), 1)
        self.assertTrue(all(len(text) <= 4096 for text in sent))
        self.assertEqual(len(self.saved), len(sent))


if __name__ == "__main__":
    unittest.main()
