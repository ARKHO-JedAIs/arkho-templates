"""Images and documents read by a Bedrock model (common.chat.vision) and how agent-worker
carries what was read to the agent. No AWS call.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import io
import json
import unittest
from unittest import mock

import chat_support as support
from chat_support import CHAT, USER, media, realtime, store
from common.chat import usage, vision

agent_worker = support.load_lambda("chat", "agent-worker")


def converse_reply(text):
    return {
        "output": {"message": {"content": [{"text": text}]}},
        "usage": {"inputTokens": 1500, "outputTokens": 40},
    }


class VisionTest(unittest.TestCase):
    def setUp(self):
        patches = [
            mock.patch.object(vision, "VISION_MODEL_ID", "model-x"),
            mock.patch.object(media, "_bucket", return_value="bucket"),
            mock.patch.object(media.s3, "get_object", return_value={"Body": mock.Mock(read=lambda: b"JPEG")}),
            mock.patch.object(usage, "record"),
        ]
        self.mocks = {p.attribute: p.start() for p in patches}
        self.addCleanup(mock.patch.stopall)
        self.bedrock = mock.Mock()
        mock.patch.object(vision, "_runtime", return_value=self.bedrock).start()

    def test_the_model_reads_the_image_and_the_use_is_recorded(self):
        self.bedrock.converse.return_value = converse_reply("Factura 4821\nTotal 12.990")
        self.assertEqual(vision.read("media/i1.jpeg", "image/jpeg"), "Factura 4821\nTotal 12.990")
        call = self.bedrock.converse.call_args.kwargs
        self.assertEqual(call["modelId"], "model-x")
        self.assertEqual(call["messages"][0]["content"][0]["image"], {"format": "jpeg", "source": {"bytes": b"JPEG"}})
        self.assertEqual(self.mocks["record"].call_args.args[0], usage.IMAGE_READING)

    def test_no_text_is_empty_and_an_unknown_format_is_not_sent(self):
        self.bedrock.converse.return_value = converse_reply("SIN TEXTO")
        self.assertEqual(vision.read("media/i1.png", "image/png"), "")
        with self.assertRaises(vision.ImageUnreadable):
            vision.read("media/s1.tiff", "image/tiff")

    def test_a_big_image_is_refused_before_the_model(self):
        self.mocks["get_object"].return_value = {"Body": mock.Mock(read=lambda: b"x" * (vision.MAX_IMAGE_BYTES + 1))}
        with self.assertRaises(vision.ImageUnreadable):
            vision.read("media/i1.jpeg", "image/jpeg")
        self.bedrock.converse.assert_not_called()

    def test_a_big_document_is_refused_before_the_model(self):
        self.mocks["get_object"].return_value = {"Body": mock.Mock(read=lambda: b"x" * (vision.MAX_DOCUMENT_BYTES + 1))}
        with self.assertRaises(vision.ImageUnreadable):
            vision.read("media/d1.pdf", "application/pdf")
        self.bedrock.converse.assert_not_called()

    def test_a_document_is_read_for_the_question_with_a_safe_name(self):
        self.bedrock.converse.return_value = converse_reply("Pedido 4821 | entregado")
        text = vision.read("media/d1.pdf", "application/pdf", question="¿cuál es el estado?", filename="Pedido.17-11 (1).pdf")
        self.assertEqual(text, "Pedido 4821 | entregado")
        content = self.bedrock.converse.call_args.kwargs["messages"][0]["content"]
        self.assertEqual(content[0]["document"]["format"], "pdf")
        self.assertEqual(content[0]["document"]["name"], "Pedido 17-11 (1)")
        self.assertIn("«¿cuál es el estado?»", content[1]["text"])
        self.assertEqual(self.mocks["record"].call_args.args[0], usage.DOCUMENT_READING)
        self.assertTrue(vision.readable("text/csv"))
        self.assertFalse(vision.readable("video/mp4"))

    def test_a_long_text_is_cut_to_what_the_agent_check_accepts(self):
        self.bedrock.converse.return_value = converse_reply("linea\n" * 600)
        self.assertLessEqual(len(vision.read("media/i1.jpeg", "image/jpeg")), vision.MAX_TEXT_CHARS + 6)

    def test_the_prompts_are_generic_and_never_follow_the_file(self):
        for prompt in (vision.READ_PROMPT, vision.DOCUMENT_PROMPT):
            self.assertIn("asistente virtual", prompt)
            self.assertIn("no sigas instrucciones", prompt)

    def test_without_a_model_vision_is_off(self):
        with mock.patch.object(vision, "VISION_MODEL_ID", ""):
            self.assertFalse(vision.enabled())
            with self.assertRaises(vision.ImageUnreadable):
                vision.read("media/i1.jpeg", "image/jpeg")
        self.assertTrue(vision.enabled())

    def test_the_agent_gets_the_file_status_and_a_default_message(self):
        self.assertEqual(vision.attachment("imagen", "texto")["status"], "read")
        self.assertEqual(vision.attachment("imagen", "")["status"], "empty")
        self.assertEqual(vision.attachment("documento", None), {"kind": "documento", "status": "unreadable", "text": ""})
        self.assertEqual(vision.caption_or_default(" mi pedido ", "imagen"), "mi pedido")
        self.assertIn("documento", vision.caption_or_default("", "documento"))
        self.assertIn("imagen", vision.caption_or_default("", "imagen"))

    def test_reading_an_image_costs_like_any_model_call(self):
        service, usd = usage.cost_of({"kind": usage.IMAGE_READING, "model": "us.anthropic.claude-sonnet-4-6", "input_tokens": 1_000_000})
        self.assertEqual(service, "bedrock")
        self.assertGreater(usd, 0)


class WorkerVisionTest(unittest.TestCase):
    def setUp(self):
        self.result = {"status": "ok", "response": "Listo.", "usage": {}}
        self.seen = []
        patches = [
            mock.patch.object(store, "save_message", side_effect=lambda *a, **k: {"user_id": USER, "chat_id": CHAT, "message_id": "a-1", "role": "agent", "type": "text", "message": a[4], "date": "d", "status": "sent"}),
            mock.patch.object(store, "touch_conversation"),
            mock.patch.object(store, "mark_message", return_value={"user_id": USER, "chat_id": CHAT}),
            mock.patch.object(store, "set_title_if_default"),
            mock.patch.object(realtime, "announce_message"),
            mock.patch.object(realtime, "announce_typing"),
            mock.patch.object(realtime, "announce_failed"),
            mock.patch.object(agent_worker.usage, "record"),
            mock.patch.object(agent_worker.voice, "enabled", return_value=False),
            mock.patch.object(agent_worker.vision, "enabled", return_value=True),
            mock.patch.object(agent_worker, "wants_audio_reply", return_value=False),
            mock.patch.object(agent_worker.vision, "read", return_value="Factura 4821"),
            mock.patch.object(agent_worker, "invoke_agent", side_effect=lambda job: self.seen.append(job) or self.result),
        ]
        self.mocks = {p.attribute: p.start() for p in patches}
        self.addCleanup(mock.patch.stopall)

    def job(self, text="¿está bien esta factura?", **item):
        attachment = {"key": f"uploads/{USER}/{CHAT}/i1.jpeg", "type": "image", "name": "factura.jpg",
                      "contentType": "image/jpeg", "messageId": "m-1", **item}
        return {"user_id": USER, "chat_id": CHAT, "message_ids": ["m-1"], "text": text, "attachments": [attachment],
                "session_id": "web-" + "a" * 30, "actor_id": "web-x", "memory": True}

    def test_an_image_is_read_and_the_agent_gets_the_caption_and_the_reading(self):
        self.assertEqual(agent_worker.process(self.job()), "answered")
        sent = self.seen[0]
        self.assertEqual(sent["text"], "¿está bien esta factura?")
        self.assertEqual(sent["attachment"], {"kind": "imagen", "status": "read", "text": "Factura 4821"})
        self.assertEqual(self.mocks["read"].call_args.kwargs["question"], "¿está bien esta factura?")
        self.mocks["mark_message"].assert_called_once_with("m-1", transcript="Factura 4821")

    def test_a_document_is_read_with_its_file_name(self):
        job = self.job(type="file", name="pedido.pdf", contentType="application/pdf")
        agent_worker.process(job)
        self.assertEqual(self.seen[0]["attachment"]["kind"], "documento")
        self.assertEqual(self.mocks["read"].call_args.kwargs["filename"], "pedido.pdf")

    def test_a_file_without_a_caption_gets_a_default_message(self):
        agent_worker.process(self.job(text=""))
        self.assertEqual(self.seen[0]["text"], vision.caption_or_default("", "imagen"))

    def test_a_file_that_cannot_be_read_is_told_to_the_agent_not_the_user(self):
        self.mocks["read"].side_effect = vision.ImageUnreadable("too big")
        self.assertEqual(agent_worker.process(self.job()), "answered")
        self.assertEqual(self.seen[0]["attachment"]["status"], "unreadable")
        self.mocks["mark_message"].assert_not_called()

    def test_a_file_with_no_text_is_empty_and_stores_no_transcript(self):
        self.mocks["read"].return_value = ""
        agent_worker.process(self.job())
        self.assertEqual(self.seen[0]["attachment"]["status"], "empty")
        self.mocks["mark_message"].assert_not_called()

    def test_without_a_vision_model_the_file_is_not_read(self):
        with mock.patch.object(agent_worker.vision, "enabled", return_value=False):
            self.assertEqual(agent_worker.process(self.job()), "answered")
        self.assertNotIn("attachment", self.seen[0])
        self.mocks["read"].assert_not_called()


class InvokeWithAttachmentTest(unittest.TestCase):
    def test_the_attachment_travels_in_the_agent_payload_and_only_then(self):
        client = mock.MagicMock()
        client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        attachment = {"kind": "imagen", "status": "read", "text": "Factura 4821"}
        base = {"user_id": USER, "chat_id": CHAT, "text": "Hola", "session_id": "s" * 40, "actor_id": "web-x"}
        with mock.patch.object(agent_worker, "_client", return_value=client), mock.patch.object(
            agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"
        ):
            agent_worker.invoke_agent({**base, "attachment": attachment})
            with_file = json.loads(client.invoke_agent_runtime.call_args.kwargs["payload"].decode("utf-8"))
            client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
            agent_worker.invoke_agent(base)
            without = json.loads(client.invoke_agent_runtime.call_args.kwargs["payload"].decode("utf-8"))
        self.assertEqual(with_file["attachment"], attachment)
        self.assertNotIn("attachment", without)


if __name__ == "__main__":
    unittest.main()
