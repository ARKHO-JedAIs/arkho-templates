"""The business API tool: path validation, customer binding and redirects."""
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

import support  # noqa: F401

from agent_core.tools.business_api import BusinessApiTools


class BusinessApiToolTest(unittest.TestCase):
    def test_refuses_encoded_traversal_and_query_injection(self):
        tool = BusinessApiTools("https://api.example.com/v1")
        with mock.patch("agent_core.tools.business_api.urlopen") as urlopen:
            for path in ("../admin", "%2e%2e/admin", "%252e%252e/admin", "a%2fb", "a%5cb", "orders?x=1", "https://evil.example.com"):
                with self.subTest(path=path):
                    self.assertIn("Invalid path", tool.call_business_api(path=path))
        urlopen.assert_not_called()

    def test_drops_model_supplied_customer_parameters(self):
        tool = BusinessApiTools("https://api.example.com/v1")
        response = mock.MagicMock()
        response.read.return_value = b"{}"
        response.__enter__.return_value = response
        with mock.patch("agent_core.tools.business_api.urlopen", return_value=response) as urlopen:
            tool.call_business_api(path="orders", params={"phone": "1", "status": "open"})
        self.assertEqual(urlopen.call_args.args[0].full_url, "https://api.example.com/v1/orders?status=open")

    def test_does_not_follow_redirects(self):
        class Redirecting(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", "http://127.0.0.1:1/secret")
                self.end_headers()

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Redirecting)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        tool = BusinessApiTools(f"http://127.0.0.1:{server.server_address[1]}/v1")
        self.assertEqual(tool.call_business_api(path="orders"), "The business API answered with HTTP 302.")


if __name__ == "__main__":
    unittest.main()
