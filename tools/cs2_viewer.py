"""Prepare the local CS2 viewer or serve its original texture images on loopback."""

import argparse
import base64
import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from cs2_audit import discover, inventory, read_entry


def catalog(palette):
    rows, images = [], {}
    for row in json.loads(palette.read_text(encoding="utf-8")):
        key = ""
        if row.get("preview"):
            preview = palette.parent / row["preview"]
            if preview.is_file():
                key = preview.stem
                images[key] = (preview, row["texture_source"])
        rows.append(dict(path=row["path"], archive=row["archive"] or row["mount"],
                         origin=row["origin"], tags=row["tags"], image=key,
                         maps=list(row["world"]), status=row["status"]))
    return rows, images


def configured_html(build, mode):
    return build.read_text(encoding="utf-8").replace(
        '<html lang="ru">', f'<html lang="ru" data-cs2-library="{mode}">', 1)


def portable(args, rows, images):
    args.out.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(args.three, args.out / "three.min.js")
    (args.out / "index.html").write_text(configured_html(args.build, "portable"), encoding="utf-8")
    # Keep one copy per source texture. Load this sidecar only on entering the walk.
    with (args.out / "cs2-palette.js").open("w", encoding="utf-8") as out:
        out.write("window.cs2LocalPalette={rows:")
        json.dump(rows, out, ensure_ascii=False, separators=(",", ":"))
        out.write(",images:{")
        for i, (key, (path, _)) in enumerate(images.items()):
            if i:
                out.write(",")
            data = base64.b64encode(path.read_bytes()).decode("ascii")
            out.write(f'"{key}":"data:image/webp;base64,{data}"')
        out.write("}};\n")


class Originals:
    def __init__(self, args, images):
        self.args = args
        self.images = images
        self.index = None
        self.lock = threading.Lock()
        self.cache = args.out / "textures"
        self.cache.mkdir(parents=True, exist_ok=True)

    def get(self, key):
        # A given hash belongs to one audited source, including its CRC and size.
        with self.lock:
            target = self.cache / (key + ".png")
            if target.is_file():
                return target
            if self.index is None:
                wanted = {source for _, source in self.images.values()}
                self.index = {e.location: e for e in inventory(discover(self.args.steam), [])
                              if e.location in wanted}
            entry = self.index.get(self.images[key][1])
            if entry is None:
                raise ValueError("Texture source is no longer installed")
            identity = f"{entry.location}:{entry.checksum}:{entry.length}"
            if entry.checksum < 0:
                identity += f":{entry.disk.stat().st_mtime_ns}"
            if hashlib.sha256(identity.encode()).hexdigest()[:24] != key:
                raise ValueError("Texture changed since the audit")
            with tempfile.TemporaryDirectory(dir=self.cache) as temp:
                raw = Path(temp, "texture.vtex_c")
                raw.write_bytes(read_entry(entry))
                dest = Path(temp, "decoded")
                result = subprocess.run([str(self.args.cli), "-i", str(raw), "-d", "-o", str(dest),
                                         "--texture_decode_flags", "ForceLDR", "--quiet"],
                                        capture_output=True, timeout=90)
                files = sorted(dest.rglob("*.png"), key=lambda p: (p.stem != "texture", len(p.name), p.name))
                if result.returncode or not files:
                    raise ValueError("Source 2 Viewer could not decode the texture")
                files[0].replace(target)
            return target


def serve(args, rows, images):
    originals = Originals(args, images)
    index = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()
    html = configured_html(args.build, "server").encode()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            route = urlsplit(self.path).path
            if self.headers.get("Host", "").split(":")[0] not in ("localhost", "127.0.0.1"):
                return self.send_error(403)
            if route == "/":
                return self.reply("text/html; charset=utf-8", html)
            if route == "/cs2/materials":
                return self.reply("application/json", index)
            if route == "/three.min.js":
                return self.reply("text/javascript", args.three.read_bytes())
            prefix, _, key = route.rpartition("/")
            if key not in images or prefix not in ("/cs2/preview", "/cs2/original"):
                return self.send_error(404)
            try:
                if prefix == "/cs2/preview":
                    self.reply("image/webp", images[key][0].read_bytes())
                else:
                    self.reply("image/png", originals.get(key).read_bytes())
            except (OSError, ValueError, subprocess.SubprocessError) as err:
                self.send_error(422, explain=str(err))

        def reply(self, mime, body):
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
                pass

    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(url, flush=True)
        if args.open:
            webbrowser.open(url)
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("portable", "serve"))
    parser.add_argument("--palette", type=Path, required=True, help="Local palette.json")
    parser.add_argument("--build", type=Path, default=Path(__file__).resolve().parents[1] / "builds/izohrona_v143.html")
    parser.add_argument("--three", type=Path, required=True, help="Local Three.js r128")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cli", type=Path, help="Source2Viewer-CLI.exe (serve)")
    parser.add_argument("--steam", type=Path)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if args.mode == "serve" and not (args.cli and args.cli.is_file()):
        parser.error("serve requires --cli pointing to Source2Viewer-CLI")
    rows, images = catalog(args.palette)
    print(f"{len(rows)} materials, {len(images)} distinct previews", flush=True)
    if args.mode == "portable":
        portable(args, rows, images)
    else:
        serve(args, rows, images)
