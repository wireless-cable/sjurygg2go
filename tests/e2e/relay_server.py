# Relay test server (REQ-PRV-020, REQ-S2T-001, REQ-S2T-002). Not part of the gate. See tests/e2e/relay.zsh.
# Usage: python3 -I relay_server.py <ip> <port-a> <port-b> <media-dir>
# Origin A (<ip>:<port-a>):
#   /            page with an MSE player. It sets the cookie s=<token> and loads /a/v.m3u8.
#   /x.html      the same player for /x/master.m3u8. That playlist lists the media playlist on origin B.
#   /a/*, /x/*   403 without the cookie s=<token> or without a Referer that starts with http://<ip>:<port-a>/.
# Origin B (<ip>:<port-b>):
#   /b/*         403 without a Referer that starts with http://<ip>:<port-a>/.
# Each request writes one line to stdout: port, status, path, cookie=ok|no, referer=ok|no, the User-Agent.
import http.server, os, secrets, sys, threading

IP, PA, PB, MEDIA = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
TOKEN = secrets.token_hex(8)
REF = f"http://{IP}:{PA}/"
TYPES = {"m3u8": "application/vnd.apple.mpegurl", "ts": "video/mp2t", "webm": "video/webm"}
PAGE = """<!doctype html><meta charset="utf-8"><title>Relay test</title>
<video title="Relay stream" width="640" height="360" muted loop></video>
<script>
// The page loads the playlist (with its cookie and Referer) and plays a small WebM through MSE (blob: URL),
// as tests/browser/pages/hls.html does. Vivaldi may not have H.264, so the page does not play the TS segments.
const v = document.querySelector('video');
const ms = new MediaSource();
v.src = URL.createObjectURL(ms);
ms.addEventListener('sourceopen', async () => {
  await (await fetch('%s')).text();
  const sb = ms.addSourceBuffer('video/webm; codecs="vp8"');
  sb.addEventListener('updateend', () => { ms.endOfStream(); v.play(); }, { once: true });
  sb.appendBuffer(await (await fetch('/page.webm')).arrayBuffer());
});
</script>
"""


def handler(port):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, body=b"", ctype="text/plain", extra=()):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in extra:
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?")[0]
            cookie = f"s={TOKEN}" in [c.strip() for c in self.headers.get("Cookie", "").split(";")]
            referer = self.headers.get("Referer", "").startswith(REF)
            code = self.route(port, path, cookie, referer)
            print(f"{port} {code} {path} cookie={'ok' if cookie else 'no'} referer={'ok' if referer else 'no'}"
                  f" ua={self.headers.get('User-Agent', '-')[:40]!r}", flush=True)

        def route(self, port, path, cookie, referer):
            if port == PA and path in ("/", "/x.html"):
                src = "/a/v.m3u8" if path == "/" else "/x/master.m3u8"
                self.reply(200, (PAGE % src).encode(), "text/html; charset=utf-8",
                           [("Set-Cookie", f"s={TOKEN}; Path=/")])
                return 200
            if port == PA and path == "/page.webm":
                self.reply(200, open(os.path.join(MEDIA, "page.webm"), "rb").read(), "video/webm")
                return 200
            if port == PA and path == "/x/master.m3u8":
                if not (cookie and referer):
                    self.reply(403)
                    return 403
                body = f"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nhttp://{IP}:{PB}/b/v.m3u8\n"
                self.reply(200, body.encode(), TYPES["m3u8"])
                return 200
            prefix = "/a/" if port == PA else "/b/"
            name = path[len(prefix):]
            fp = os.path.join(MEDIA, "hls", name)
            if not path.startswith(prefix) or "/" in name or not os.path.isfile(fp):
                self.reply(404)
                return 404
            if not referer or (port == PA and not cookie):
                self.reply(403)
                return 403
            self.reply(200, open(fp, "rb").read(), TYPES.get(name.rsplit(".", 1)[-1], "application/octet-stream"))
            return 200

    return H


print(f"token {TOKEN} A http://{IP}:{PA}/ B http://{IP}:{PB}/", flush=True)
for p in (PA, PB):
    srv = http.server.ThreadingHTTPServer((IP, p), handler(p))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
threading.Event().wait()
