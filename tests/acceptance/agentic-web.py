"""After bash tools/build-agentic-web.sh, run with Python Playwright and Chromium."""
import json
import shutil
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class PublicFiles(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, *args):
        pass


def check_peer(page, base):
    # A separate origin uses its own engine to load the exported network.
    page.goto(base.replace("127.0.0.1", "localhost") + "caller.html")
    result = page.evaluate("""async base => {
        const {Engine} = await import("./agentic-web/runtime/engine.js");
        const caller = new Engine({originUrl: new URL("./agentic-web/", location.href).href});
        await caller.loadTop();
        const peer = await caller.resolveRemote(base + "agentic-web/roppo", [], null,
            {allowed_peers: [new URL(base).origin]});
        peer.llm.chat = async ({tools}) => ({
            content: tools.map(t => t.function.name).join(" "), toolCalls: []
        });
        const reply = await peer.invoke({user_message: {text: "Test"}});
        return reply.result.text;
    }""", base)
    assert "researcher" in result and "website_read_template" not in result


def check(page, base):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    calls = []

    def respond(route):
        request = route.request
        if request.url.startswith(base):
            return route.continue_()
        if request.url in {"https://provider.example/agent-manifest.json", "https://openrouter.ai/agent-manifest.json"}:
            assert "authorization" not in request.headers
            return route.fulfill(status=404, body="")
        target = "provider.example" if len(calls) == 3 else "openrouter.ai/api" if len(calls) == 4 else "api.openai.com"
        assert request.url == f"https://{target}/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer fixture"
        body = request.post_data_json
        assert body["stream"]
        if target == "api.openai.com":
            assert body["model"] == "gpt-6-luna" and body["reasoning_effort"] == "none"
            assert "provider" not in body and "reasoning" not in body
        elif target == "openrouter.ai/api":
            assert body["model"] == "openai/gpt-6-luna"
            assert body["reasoning"] == {"effort": "none"}
            assert body["provider"] == {"only": ["openai"], "allow_fallbacks": False, "require_parameters": True}
            assert "reasoning_effort" not in body
        else:
            assert body["model"] == "fixture-model"
            assert not {"reasoning_effort", "reasoning", "provider"} & body.keys()
        calls.append(body)
        # Exercise a real tool round trip through the browser engine with synthetic SSE.
        if len(calls) == 1:
            assert "website_read_template" in [tool["function"]["name"] for tool in body["tools"]]
            delta = {"tool_calls": [{"index": 0, "id": "read", "type": "function",
                                     "function": {"name": "website_read_template", "arguments": "{}"}}]}
        elif len(calls) == 2:
            receipt = json.loads(body["messages"][-1]["content"])
            assert receipt["result"]["team"] == "Publication planning"
            delta = {"content": "Fixture response"}
        elif len(calls) == 3:
            return route.fulfill(status=401, body="Invalid key")
        elif len(calls) == 4:
            delta = {"content": "Custom provider response"}
        else:
            delta = {"content": "OpenRouter fixture response"}
        chunk = {"model": body["model"], "choices": [{"delta": delta}]}
        route.fulfill(content_type="text/event-stream", body=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    page.route("**/*", respond)
    page.goto(base + "agentic-web/")
    status = page.locator("#status")
    expect(status).to_have_text("Ready")
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.fill("#brief", "   ")
    page.locator("#send").click()
    expect(status).to_have_text("Ready")
    page.select_option("#template", "paper")
    page.select_option("#template", "study")
    page.locator("#brief").press("Enter")
    expect(status).to_have_text("Report ready", timeout=15000)
    for role in ["Researcher", "Planner", "Reviewer"]:
        expect(page.locator("li strong", has_text=role)).to_have_count(2)
    expect(page.locator("#answer")).to_contain_text("Pilot offline reading")
    with page.expect_download() as download:
        page.locator("#download").click()
    report = Path(download.value.path()).read_text()
    assert "Scripted example" in report and "Read the team template" in report
    assert not calls

    page.emulate_media(color_scheme="dark", reduced_motion="reduce")
    page.set_viewport_size({"width": 390, "height": 844})
    page.select_option("#template", "paper")
    page.locator("#settings").click()
    page.fill("#key", "fixture")
    expect(page.locator("#model")).to_have_value("gpt-6-luna")
    # Re-selecting the current provider should keep the model and key.
    page.select_option("#router", "https://api.openai.com/v1")
    expect(page.locator("#key")).to_have_value("fixture")
    expect(page.locator("#model")).to_have_value("gpt-6-luna")
    page.locator('[data-agent-check="key-save"]').click()
    page.locator("#send").click()
    expect(page.locator("#answer")).to_have_text("Fixture response")
    page.locator("#send").click()
    expect(status).to_have_text("Stopped")
    expect(page.locator("article")).to_be_hidden()
    expect(page.locator("#send")).to_be_enabled()
    page.locator("#settings").click()
    page.select_option("#router", "custom")
    page.fill("#endpoint", "http://provider.example/v1")
    page.fill("#key", "fixture")
    page.fill("#model", "fixture-model")
    page.locator('[data-agent-check="key-save"]').click()
    expect(page.locator("#endpoint")).to_be_focused()
    page.fill("#endpoint", "https://provider.example/v1/")
    expect(page.locator("#key")).to_have_value("")
    page.fill("#key", "fixture")
    page.locator('[data-agent-check="key-save"]').click()
    page.locator("#send").click()
    expect(page.locator("#answer")).to_have_text("Custom provider response")
    page.locator("#settings").click()
    page.select_option("#router", "https://openrouter.ai/api/v1")
    expect(page.locator("#model")).to_have_value("openai/gpt-6-luna")
    page.fill("#key", "fixture")
    page.locator('[data-agent-check="key-save"]').click()
    page.locator("#send").click()
    expect(page.locator("#answer")).to_have_text("OpenRouter fixture response")
    page.locator("#settings").click()
    page.locator("#demo").click()
    page.locator("#send").click()
    expect(page.locator("#answer")).to_contain_text("qualitative paper", timeout=15000)
    assert len(calls) == 5
    page.route("**/agent-network.json", lambda route: route.fulfill(json={"tools": []}))
    page.reload()
    expect(status).to_have_text("Unavailable")
    expect(page.locator("#send")).to_be_disabled()
    assert not errors, errors


if __name__ == "__main__":
    # Exercise a subdirectory, like a GitHub Pages project.
    with TemporaryDirectory() as tmp, sync_playwright() as playwright:
        root = Path(tmp)
        (root / "agentic-web").symlink_to(Path(".local/agentic-web").resolve(), target_is_directory=True)
        (root / "caller.html").write_text("<!doctype html><title>Test caller</title>")
        handler = partial(PublicFiles, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
            base = f"http://127.0.0.1:{server.server_port}/"
            try:
                check_peer(browser.new_page(), base)
                check(browser.new_page(), base)
            finally:
                browser.close()
                server.shutdown()
