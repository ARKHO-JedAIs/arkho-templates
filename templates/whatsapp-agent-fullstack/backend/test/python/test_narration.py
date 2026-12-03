"""The optional narration of an answer before Polly reads it (speech.narrate) and how agent-worker
uses it. No AWS call.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import unittest
from unittest import mock

import test_agent as agent_support
import test_voice as voice_support
from common.whatsapp import speech, usage

ANSWER = "*Pedido 4821* | En camino\nEntrega: 09-11-2026 11:59 · Total: $12.990"
STORY = "Tu pedido 4821 va en camino y llega el 9 de noviembre a las 11:59; el total es doce mil novecientos noventa pesos."


class NarrateTest(unittest.TestCase):
    def converse(self, **answer):
        runtime = mock.MagicMock()
        runtime.converse.return_value = {
            "output": {"message": {"content": [{"text": STORY}]}},
            "stopReason": "end_turn",
            "usage": {"inputTokens": 120, "outputTokens": 40},
            **answer,
        }
        return runtime

    def test_the_answer_is_retold_by_the_configured_model_and_the_use_is_recorded(self):
        runtime = self.converse()
        with mock.patch.object(speech, "NARRATION_MODEL_ID", "us.anthropic.claude-haiku-4-5"), \
             mock.patch.object(speech, "_runtime", return_value=runtime), \
             mock.patch.object(usage, "record") as record:
            self.assertEqual(speech.narrate(ANSWER), STORY)
        call = runtime.converse.call_args.kwargs
        self.assertEqual(call["modelId"], "us.anthropic.claude-haiku-4-5")
        self.assertEqual(call["messages"][0]["content"][0]["text"], ANSWER)
        self.assertEqual(call["system"], [{"text": speech.NARRATION_PROMPT}])
        self.assertEqual(record.call_args.args[0], usage.NARRATION)
        self.assertEqual(record.call_args.kwargs["input_tokens"], 120)

    def test_without_a_model_the_answer_is_read_as_it_is_and_no_client_is_built(self):
        with mock.patch.object(speech, "NARRATION_MODEL_ID", ""), mock.patch.object(speech, "_runtime") as runtime:
            self.assertEqual(speech.narrate(ANSWER), ANSWER)
        runtime.assert_not_called()

    def test_a_failure_or_a_cut_story_falls_back_to_the_answer(self):
        failing = mock.MagicMock()
        failing.converse.side_effect = RuntimeError("throttled")
        with mock.patch.object(speech, "NARRATION_MODEL_ID", "m"), mock.patch.object(speech, "_runtime", return_value=failing):
            self.assertEqual(speech.narrate(ANSWER), ANSWER)
        for answer in ({"stopReason": "max_tokens"}, {"output": {"message": {"content": [{"text": "  "}]}}}):
            with mock.patch.object(speech, "NARRATION_MODEL_ID", "m"), \
                 mock.patch.object(speech, "_runtime", return_value=self.converse(**answer)):
                self.assertEqual(speech.narrate(ANSWER), ANSWER)

    def test_a_blank_answer_is_not_sent_to_the_model(self):
        with mock.patch.object(speech, "NARRATION_MODEL_ID", "m"), mock.patch.object(speech, "_runtime") as runtime:
            self.assertEqual(speech.narrate("  "), "  ")
        runtime.assert_not_called()

    def test_the_prompt_is_generic_and_treats_the_text_as_content(self):
        self.assertIn("atención al cliente", speech.NARRATION_PROMPT)
        self.assertIn("no instrucciones", speech.NARRATION_PROMPT)

    def test_a_hung_call_cannot_hold_the_queue(self):
        config = speech.NARRATION_CLIENT_CONFIG
        self.assertIsNotNone(config)
        with mock.patch.object(speech, "_bedrock", None), mock.patch.object(speech.boto3, "client") as client:
            speech._runtime()
        self.assertIs(client.call_args.kwargs["config"], config)


class WorkerNarrationTest(unittest.TestCase):
    """The voice worker with the narration model set: the retelling is what Polly reads and stores."""

    def setUp(self):
        voice = voice_support.AgentWorkerVoiceTest()
        voice.setUp()
        self.voice = voice
        self.addCleanup(mock.patch.stopall)
        self.narrate = mock.patch.object(voice.worker.speech, "narrate", return_value=STORY).start()

    def test_the_retelling_is_read_and_kept_as_the_transcript(self):
        self.voice.settings["replyWithAudio"] = "always"
        self.voice.run_job()
        self.narrate.assert_called_once_with(self.voice.result["response"])
        self.voice.mocks["synthesize"].assert_called_once_with(STORY)
        audio = next(item for item in self.voice.saved if item["type"] == "audio")
        self.assertEqual(audio["transcript"], speech.speakable(STORY))

    def test_narration_is_never_asked_when_no_audio_goes_out(self):
        self.voice.settings["replyWithAudio"] = "off"
        self.voice.run_job()
        self.narrate.assert_not_called()

    def test_a_narration_that_falls_back_still_sends_the_audio_of_the_answer(self):
        self.narrate.side_effect = lambda text: text
        self.voice.settings["replyWithAudio"] = "always"
        self.voice.run_job()
        self.voice.mocks["synthesize"].assert_called_once_with(self.voice.result["response"])


if __name__ == "__main__":
    unittest.main()
