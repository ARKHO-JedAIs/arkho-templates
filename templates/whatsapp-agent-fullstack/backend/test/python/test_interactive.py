"""Reply buttons, lists and locations: the WhatsApp senders (common.whatsapp.messaging), the checks
of an agent answer's optional ``buttons`` / ``list`` / ``location`` (common.whatsapp.interactive)
and how agent-worker sends them. No AWS call.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import json
import unittest
from unittest import mock

import test_agent as worker_support
from common.whatsapp import interactive, messaging

agent_worker = worker_support.agent_worker
PHONE = worker_support.PHONE


def sent_payload(call) -> dict:
    return json.loads(call.kwargs["message"].decode("utf-8"))


class SendersTest(unittest.TestCase):
    def setUp(self):
        self.social = mock.MagicMock()
        self.social.send_whatsapp_message.return_value = {"messageId": "wamid.out"}
        patches = [
            mock.patch.object(messaging, "social_messaging", self.social),
            mock.patch.object(messaging.config, "origination_phone_number_id", return_value="arn:phone"),
            mock.patch.object(messaging.config, "meta_api_version", return_value="v20.0"),
            mock.patch.object(messaging.usage, "record"),
        ]
        self.mocks = {p.attribute: p.start() for p in patches}
        self.addCleanup(mock.patch.stopall)

    def payload(self) -> dict:
        return sent_payload(self.social.send_whatsapp_message.call_args)

    def test_buttons_are_cut_to_the_whatsapp_limits(self):
        buttons = [{"id": "i" * 300, "title": "t" * 30}] + [{"id": str(n), "title": f"Opcion {n}"} for n in range(4)]
        self.assertEqual(messaging.send_buttons(PHONE, "b" * 2000, buttons), "wamid.out")
        interactive_part = self.payload()["interactive"]
        self.assertEqual(interactive_part["type"], "button")
        self.assertEqual(len(interactive_part["body"]["text"]), 1024)
        sent = interactive_part["action"]["buttons"]
        self.assertEqual(len(sent), 3)
        self.assertEqual((len(sent[0]["reply"]["id"]), len(sent[0]["reply"]["title"])), (256, 20))
        self.assertEqual(self.payload()["to"], f"+{PHONE}")
        self.assertEqual(self.mocks["record"].call_args.kwargs["type"], "interactive")

    def test_a_list_keeps_ten_rows_with_their_limits(self):
        rows = [{"id": str(n), "title": "t" * 40, "description": "d" * 100} for n in range(12)]
        messaging.send_list(PHONE, "b" * 5000, "Ver opciones " * 3, rows, "arn:other")
        part = self.payload()["interactive"]
        self.assertEqual(part["type"], "list")
        self.assertEqual(len(part["body"]["text"]), 4096)
        self.assertEqual(len(part["action"]["button"]), 20)
        sent = part["action"]["sections"][0]["rows"]
        self.assertEqual(len(sent), 10)
        self.assertEqual((len(sent[0]["title"]), len(sent[0]["description"])), (24, 72))
        self.assertEqual(self.social.send_whatsapp_message.call_args.kwargs["originationPhoneNumberId"], "arn:other")

    def test_a_row_without_a_description_sends_none(self):
        messaging.send_list(PHONE, "Elige", "Ver", [{"id": "a", "title": "A"}])
        self.assertNotIn("description", self.payload()["interactive"]["action"]["sections"][0]["rows"][0])

    def test_a_location_is_a_native_pin(self):
        messaging.send_location(PHONE, -33.45, -70.66, "Sucursal Centro", "Av. Principal 123")
        payload = self.payload()
        self.assertEqual(payload["type"], "location")
        self.assertEqual(payload["location"], {"latitude": -33.45, "longitude": -70.66, "name": "Sucursal Centro", "address": "Av. Principal 123"})
        messaging.send_location(PHONE, -33.45, -70.66)
        self.assertEqual(self.payload()["location"], {"latitude": -33.45, "longitude": -70.66})


class OfferChecksTest(unittest.TestCase):
    def test_valid_buttons_pass_and_the_id_defaults_to_the_title(self):
        self.assertEqual(
            interactive.buttons([{"id": "yes", "title": "Sí"}, {"title": "No"}]),
            [{"id": "yes", "title": "Sí"}, {"id": "No", "title": "No"}],
        )

    def test_invalid_duplicate_and_extra_buttons_are_dropped(self):
        raw = [
            {"id": "a", "title": "x" * 21},
            {"id": "a" * 257, "title": "Largo"},
            "texto",
            {"id": "ok", "title": "Uno"},
            {"id": "ok", "title": "Otro id repetido"},
            {"id": "two", "title": "Dos"},
            {"id": "three", "title": "Tres"},
            {"id": "four", "title": "Cuatro"},
        ]
        self.assertEqual([b["title"] for b in interactive.buttons(raw)], ["Uno", "Dos", "Tres"])
        self.assertEqual(interactive.buttons("no es una lista"), [])

    def test_a_list_keeps_its_valid_rows(self):
        raw = {"button": "Ver opciones", "rows": [{"id": "r1", "title": "Retiro", "description": "En tienda"}, {"title": "x" * 25}, {"title": "Despacho"}]}
        self.assertEqual(
            interactive.choice_list(raw),
            {"button": "Ver opciones", "rows": [{"id": "r1", "title": "Retiro", "description": "En tienda"}, {"id": "Despacho", "title": "Despacho"}]},
        )

    def test_a_list_without_a_label_or_rows_is_dropped(self):
        self.assertIsNone(interactive.choice_list({"button": "", "rows": [{"title": "A"}]}))
        self.assertIsNone(interactive.choice_list({"button": "x" * 21, "rows": [{"title": "A"}]}))
        self.assertIsNone(interactive.choice_list({"button": "Ver", "rows": []}))
        self.assertIsNone(interactive.choice_list("nada"))

    def test_only_real_coordinates_make_a_location(self):
        self.assertEqual(interactive.location({"latitude": "-33.4", "longitude": -70.6, "name": " Tienda "}), {"latitude": -33.4, "longitude": -70.6, "name": "Tienda"})
        for raw in ({"latitude": 91, "longitude": 0}, {"latitude": 0, "longitude": -181}, {"latitude": "x", "longitude": 1}, {"latitude": float("nan"), "longitude": 1}, {}, None):
            with self.subTest(raw=raw):
                self.assertIsNone(interactive.location(raw))

    def test_buttons_win_over_a_list_and_nothing_valid_is_nothing(self):
        both = {"buttons": [{"title": "Sí"}], "list": {"button": "Ver", "rows": [{"title": "A"}]}}
        self.assertEqual(list(interactive.offer(both)), ["buttons"])
        self.assertEqual(list(interactive.offer({"list": both["list"]})), ["list"])
        self.assertEqual(interactive.offer({"buttons": [{"title": "x" * 30}]}), {})
        self.assertEqual(interactive.offer({}), {})

    def test_the_inbox_text_is_the_body_and_the_titles_in_brackets(self):
        self.assertEqual(interactive.stored_text("¿Confirmas?", ["Sí", "No"]), "¿Confirmas? [Sí] [No]")


class WorkerInteractiveTest(unittest.TestCase):
    def setUp(self):
        worker = worker_support.AgentWorkerTest()
        worker.setUp()
        self.saved, self.mocks, self.result = worker.saved, worker.mocks, worker.result
        self.addCleanup(mock.patch.stopall)
        extra = [
            mock.patch.object(messaging, "send_buttons", return_value="wamid.buttons"),
            mock.patch.object(messaging, "send_list", return_value="wamid.list"),
            mock.patch.object(messaging, "send_location", return_value="wamid.pin"),
        ]
        self.mocks.update({p.attribute: p.start() for p in extra})

    def run_job(self):
        return agent_worker.process(worker_support.job())

    def test_a_plain_answer_is_unchanged(self):
        self.assertEqual(self.run_job(), "answered")
        self.mocks["send_text"].assert_called_once()
        for name in ("send_buttons", "send_list", "send_location"):
            self.mocks[name].assert_not_called()

    def test_buttons_carry_the_answer_as_their_body_and_are_stored_for_the_inbox(self):
        self.result.update({"response": "¿Confirmas tu pedido?", "buttons": [{"id": "yes", "title": "Sí"}, {"id": "no", "title": "No"}]})
        self.assertEqual(self.run_job(), "answered")
        self.mocks["send_text"].assert_not_called()
        self.assertEqual(self.mocks["send_buttons"].call_args.args[1], "¿Confirmas tu pedido?")
        self.assertEqual(self.mocks["send_buttons"].call_args.args[2], [{"id": "yes", "title": "Sí"}, {"id": "no", "title": "No"}])
        stored = self.saved[0]
        self.assertEqual((stored["type"], stored["message"]), ("interactive", "¿Confirmas tu pedido? [Sí] [No]"))
        self.assertEqual((stored["sent_by"], stored["message_id"]), ("agent", "wamid.buttons"))
        self.mocks["announce_message"].assert_called_once()

    def test_a_list_is_sent_and_stored_with_its_row_titles(self):
        self.result.update({"response": "Elige cómo recibirlo", "list": {"button": "Ver opciones", "rows": [{"id": "pickup", "title": "Retiro"}, {"id": "ship", "title": "Despacho"}]}})
        self.run_job()
        args = self.mocks["send_list"].call_args.args
        self.assertEqual((args[1], args[2]), ("Elige cómo recibirlo", "Ver opciones"))
        self.assertEqual(self.saved[0]["message"], "Elige cómo recibirlo [Retiro] [Despacho]")

    def test_an_answer_too_long_for_the_body_goes_first_and_the_buttons_follow(self):
        long_answer = "palabra " * 200
        self.result.update({"response": long_answer, "buttons": [{"title": "Sí"}]})
        self.run_job()
        self.assertEqual(self.mocks["send_text"].call_args.args[1], long_answer.strip())
        self.assertEqual(self.mocks["send_buttons"].call_args.args[1], agent_worker.CHOOSE_BODY)
        self.assertEqual([item["type"] for item in self.saved], ["text", "interactive"])

    def test_a_failed_interactive_send_falls_back_to_the_plain_text(self):
        self.mocks["send_buttons"].side_effect = RuntimeError("rejected")
        self.result.update({"response": "¿Confirmas?", "buttons": [{"title": "Sí"}]})
        self.assertEqual(self.run_job(), "answered")
        self.mocks["send_text"].assert_called_once_with(PHONE, "¿Confirmas?", "arn:phone")
        self.assertEqual([item["type"] for item in self.saved], ["text"])
        self.mocks["hand_to_person"].assert_not_called()

    def test_invalid_buttons_never_reach_whatsapp(self):
        self.result.update({"response": "Hola", "buttons": [{"title": "x" * 40}], "list": {"button": "", "rows": []}})
        self.assertEqual(self.run_job(), "answered")
        self.mocks["send_buttons"].assert_not_called()
        self.mocks["send_list"].assert_not_called()
        self.mocks["send_text"].assert_called_once()

    def test_a_location_is_a_pin_after_the_text_and_stored_like_a_received_one(self):
        place = {"latitude": -33.45, "longitude": -70.66, "name": "Sucursal Centro", "address": "Av. Principal 123"}
        self.result.update({"response": "Estamos aquí", "location": place})
        self.run_job()
        self.mocks["send_text"].assert_called_once()
        self.assertEqual(self.mocks["send_location"].call_args.args, (PHONE, -33.45, -70.66, "Sucursal Centro", "Av. Principal 123", "arn:phone"))
        pin = self.saved[-1]
        self.assertEqual((pin["type"], pin["message"]), ("location", "[Ubicación] Sucursal Centro"))
        self.assertEqual(pin["payload"], place)

    def test_a_failed_pin_never_fails_the_turn(self):
        self.mocks["send_location"].side_effect = RuntimeError("rejected")
        self.result.update({"response": "Estamos aquí", "location": {"latitude": 1, "longitude": 2}})
        self.assertEqual(self.run_job(), "answered")
        self.mocks["hand_to_person"].assert_not_called()

    def test_an_invalid_location_is_not_sent(self):
        self.result.update({"response": "Estamos aquí", "location": {"latitude": 95, "longitude": 2}})
        self.run_job()
        self.mocks["send_location"].assert_not_called()


if __name__ == "__main__":
    unittest.main()
