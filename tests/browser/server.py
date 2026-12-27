# Test server for the browser tests (REQ-TST-010). Usage: python3 -I server.py <port> <media-dir>
# Serves the test pages from this folder and the generated media files. Binds 127.0.0.1 only.
import http.server, os, sys, time

PORT, MEDIA = int(sys.argv[1]), sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
TYPES = {"html": "text/html; charset=utf-8", "js": "text/javascript", "mp4": "video/mp4", "webm": "video/webm",
         "m3u8": "application/vnd.apple.mpegurl", "mpd": "application/dash+xml"}


# The URL shapes of a real player (aniwaves.tv, Vidplay): the HLS playlist at /cdns/<id>?t.m3u8&v.m3u8, sent as
# image/jpeg, and an XHR for thumbnails at /sprites/<id>/sprite.vtt. The body is the test playlist for both.
# The URL shape of Vimeo (F8): playlists in folders under /av/. The body is the test playlist too.
SHAPES = {"/cdns/": "image/jpeg", "/sprites/": "application/octet-stream", "/av/": "application/vnd.apple.mpegurl"}


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        name = os.path.basename(path)
        root = MEDIA if path.startswith("/media/") else os.path.join(HERE, "pages")
        fp = os.path.join(root, name)
        ext = name.rsplit(".", 1)[-1]
        ctype = next((t for p, t in SHAPES.items() if path.startswith(p)), None)
        if ctype:
            fp = os.path.join(MEDIA, "v.m3u8")
        elif path in ("/" + name, "/media/" + name) and ext in TYPES:
            ctype = TYPES[ext]
        if not ctype or not os.path.isfile(fp):
            self.send_response(404)
            self.end_headers()
            return
        # A slow page: the old page of the tab runs until the answer arrives.
        if self.path.endswith("?slow"):
            time.sleep(1.5)
        data = open(fp, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if name.endswith(".html"):
            self.send_header("Set-Cookie", "testsession=c00kie; Path=/")
        else:
            # frames.html: a frame of another site reads the media (IT-DET-003).
            self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(data)


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
