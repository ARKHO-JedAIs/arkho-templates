"""Received images and documents read by a Bedrock model (common.whatsapp.vision) and how
ws-handler and agent-worker carry them to the agent. No AWS call.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import io
import json
import unittest
from unittest import mock

import test_agent as worker_support
from common.whatsapp import media, usage, vision

agent_worker = worker_support.agent_worker
ws_handler = worker_support.ws_handler
PHONE = worker_support.PHONE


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
            self.assertIn("atención al cliente", prompt)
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
        worker = worker_support.AgentWorkerTest()
        worker.setUp()
        self.saved, self.mocks, self.result = worker.saved, worker.mocks, worker.result
        self.addCleanup(mock.patch.stopall)
        extra = [
            mock.patch.object(agent_worker.store, "mark_message", return_value={"phone": PHONE}),
            mock.patch.object(agent_worker.realtime, "publish"),
            mock.patch.object(agent_worker.media, "exposed", side_effect=lambda item: item),
            mock.patch.object(agent_worker.vision, "VISION_MODEL_ID", "model-x"),
            mock.patch.object(agent_worker.vision, "read", return_value="Factura 4821"),
        ]
        self.mocks.update({p.attribute: p.start() for p in extra})
        self.seen = []
        self.mocks["invoke_agent"].side_effect = lambda job: self.seen.append(job) or self.result

    def image_job(self, **extra):
        stored = {"key": "media/i1.jpeg", "mimeType": "image/jpeg", "filename": ""}
        return worker_support.job(text="[Imagen] ¿está bien esta factura?", image=stored, **extra)

    def test_an_image_is_read_and_the_agent_gets_the_caption_and_the_text(self):
        self.assertEqual(agent_worker.process(self.image_job()), "answered")
        sent = self.seen[0]
        self.assertEqual(sent["text"], "¿está bien esta factura?")
        self.assertEqual(sent["attachment"], {"kind": "imagen", "status": "read", "text": "Factura 4821"})
        self.assertEqual(self.mocks["read"].call_args.kwargs["question"], "¿está bien esta factura?")
        self.assertEqual(self.mocks["mark_message"].call_args.kwargs["transcript"], "Factura 4821")

    def test_a_document_is_read_for_the_caption_with_its_file_name(self):
        stored = {"key": "media/d1.pdf", "mimeType": "application/pdf", "filename": "pedido.pdf"}
        job = worker_support.job(text="[Documento] qué dice?", document=stored)
        self.assertEqual(agent_worker.process(job), "answered")
        self.assertEqual(self.seen[0]["attachment"]["kind"], "documento")
        self.assertEqual(self.mocks["read"].call_args.kwargs["filename"], "pedido.pdf")

    def test_a_file_without_a_caption_gets_a_default_message(self):
        job = worker_support.job(text="[Imagen]", image={"key": "media/i1.jpeg", "mimeType": "image/jpeg"})
        agent_worker.process(job)
        self.assertEqual(self.seen[0]["text"], vision.caption_or_default("", "imagen"))

    def test_a_file_that_cannot_be_read_is_told_to_the_agent_not_the_customer(self):
        self.mocks["read"].side_effect = vision.ImageUnreadable("too big")
        self.assertEqual(agent_worker.process(self.image_job()), "answered")
        self.assertEqual(self.seen[0]["attachment"]["status"], "unreadable")
        self.mocks["mark_message"].assert_not_called()

    def test_a_file_with_no_text_is_empty_and_stores_no_transcript(self):
        self.mocks["read"].return_value = ""
        agent_worker.process(self.image_job())
        self.assertEqual(self.seen[0]["attachment"]["status"], "empty")
        self.mocks["mark_message"].assert_not_called()

    def test_without_a_vision_model_the_file_reaches_the_agent_as_it_always_did(self):
        with mock.patch.object(agent_worker.vision, "VISION_MODEL_ID", ""):
            self.assertEqual(agent_worker.process(self.image_job()), "answered")
        self.assertEqual(self.seen[0]["text"], "[Imagen] ¿está bien esta factura?")
        self.assertNotIn("attachment", self.seen[0])
        self.mocks["read"].assert_not_called()

    def test_a_person_who_took_over_is_not_read_for(self):
        self.mocks["get_conversation"].side_effect = lambda phone: worker_support.open_conversation(mode="human")
        self.assertEqual(agent_worker.process(self.image_job()), "skipped_human")
        self.mocks["read"].assert_not_called()


class InvokeWithAttachmentTest(unittest.TestCase):
    def test_the_attachment_travels_in_the_agent_payload_and_only_then(self):
        client = mock.MagicMock()
        client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
        attachment = {"kind": "imagen", "status": "read", "text": "Factura 4821"}
        with mock.patch.object(agent_worker, "_client", return_value=client), \
             mock.patch.object(agent_worker, "recent_activity_for", return_value=[]), \
             mock.patch.object(agent_worker, "AGENT_RUNTIME_ARN", "arn:runtime"):
            agent_worker.invoke_agent(worker_support.job(attachment=attachment))
            with_file = json.loads(client.invoke_agent_runtime.call_args.kwargs["payload"].decode("utf-8"))
            client.invoke_agent_runtime.return_value = {"response": io.BytesIO(b'{"status": "ok", "response": "Hola"}')}
            agent_worker.invoke_agent(worker_support.job())
            without = json.loads(client.invoke_agent_runtime.call_args.kwargs["payload"].decode("utf-8"))
        self.assertEqual(with_file["attachment"], attachment)
        self.assertNotIn("attachment", without)


class WsHandlerFilesTest(unittest.TestCase):
    """The job ws-handler queues carries the stored file, so the worker can read it."""

    def setUp(self):
        routing = worker_support.WsHandlerRoutingTest()
        routing.setUp()
        routing.with_agent()
        self.mocks = routing.mocks
        self.addCleanup(mock.patch.stopall)

    def queued(self):
        return self.mocks["enqueue"].call_args.args[0]

    def test_an_image_is_queued_with_its_stored_file(self):
        image = {"from": PHONE, "id": "wamid.2", "type": "image", "image": {"id": "m1", "caption": "mi factura", "mime_type": "image/jpeg"}}
        ws_handler.handler(worker_support.support.sns_event(image), None)
        self.assertEqual(self.queued()["text"], "[Imagen] mi factura")
        self.assertEqual(self.queued()["image"], {"key": "media/m1.jpg", "mimeType": "image/jpeg", "filename": ""})
        self.assertNotIn("document", self.queued())

    def test_a_document_is_queued_with_its_file_name(self):
        document = {"from": PHONE, "id": "wamid.3", "type": "document", "document": {"id": "m2", "filename": "pedido.pdf", "mime_type": "application/pdf"}}
        ws_handler.handler(worker_support.support.sns_event(document), None)
        self.assertEqual(self.queued()["document"]["filename"], "pedido.pdf")

    def test_a_tap_on_a_button_reaches_the_agent_as_the_title_text(self):
        reply = {"from": PHONE, "id": "wamid.4", "type": "interactive", "interactive": {"type": "button_reply", "button_reply": {"id": "confirm", "title": "Sí, confirmar"}}}
        ws_handler.handler(worker_support.support.sns_event(reply), None)
        self.assertEqual(self.queued()["text"], "Sí, confirmar")

    def test_a_pick_in_a_list_reaches_the_agent_as_the_row_title_text(self):
        reply = {"from": PHONE, "id": "wamid.5", "type": "interactive", "interactive": {"type": "list_reply", "list_reply": {"id": "r1", "title": "Retiro en tienda"}}}
        ws_handler.handler(worker_support.support.sns_event(reply), None)
        self.assertEqual(self.queued()["text"], "Retiro en tienda")


if __name__ == "__main__":
    unittest.main()
