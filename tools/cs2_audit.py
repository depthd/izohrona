"""Read-only inventory of Steam app 730 and its locally installed Workshop files."""

import argparse
import csv
import hashlib
import json
import os
import re
import struct
import subprocess
import tempfile
import zlib
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path, PurePosixPath


VPK_MAGIC = 0x55AA1234
INLINE = 0x7FFF
MATERIAL = ".vmat_c"
TEXTURE = ".vtex_c"
CHUNK = re.compile(r"(.*)_([0-9]{3,})\.vpk$", re.I)
MAP_SOURCE = re.compile(r"^(maps/.+)\.vmap(?:_c)?$", re.I)
GEOMETRY = (".vwrld_c", ".vwnod_c", ".vmesh_c", ".vphys_c")
RADAR = re.compile(
    r"^(?:resource/overviews|panorama/images/overheadmaps)/([^/]+?)"
    r"(?:_radar(?:_[^.]*)?)?\.(?:txt|dds|png|tga|vtex_c|svg|vsvg_c)$", re.I
)
NAV = re.compile(r"^(maps/.+?)(?:_nav)?\.(?:nav|vnav_c|nav_c)$", re.I)
LOOSE_TYPES = (MATERIAL, TEXTURE, ".vmap", ".vmap_c", *GEOMETRY,
               ".nav", ".nav_c", ".vnav_c", ".txt", ".dds", ".png", ".tga", ".svg", ".vsvg_c")


@dataclass(frozen=True)
class Entry:
    scope: str
    mount: str
    archive: str
    game_path: str
    disk: Path
    offset: int
    length: int
    preload: bytes = b""
    checksum: int = -1

    @property
    def location(self):
        return f"{self.archive}::{self.game_path}" if self.archive else self.disk_id

    @property
    def disk_id(self):
        return f"{self.mount}/{self.game_path}"


@lru_cache(maxsize=256)
def file_extent(path):
    return path.stat().st_size


def vdf_value(path, key):
    match = re.search(r'^\s*"' + re.escape(key) + r'"\s*"([^"]+)"',
                      path.read_text(encoding="utf-8-sig"), re.M)
    if not match:
        raise ValueError(f"{key} missing in {path}")
    return match[1]


def discover(steam):
    if not steam:
        import winreg

        candidates = [
            (winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
        ]
        for hive, key, field in candidates:
            try:
                with winreg.OpenKey(hive, key) as handle:
                    steam = Path(winreg.QueryValueEx(handle, field)[0])
                    if steam.is_dir():
                        break
            except OSError:
                continue
        else:
            raise FileNotFoundError("Steam registry entry missing; pass --steam")

    libraries = {steam.resolve()}
    for path in (steam / "steamapps/libraryfolders.vdf", steam / "config/libraryfolders.vdf"):
        if path.is_file():
            contents = path.read_text(encoding="utf-8-sig")
            for value in re.findall(r'^\s*"path"\s*"([^"]+)"', contents, re.M | re.I):
                libraries.add(Path(value.replace("\\\\", "\\")).resolve())
    return sorted(libraries)


def mapped_span(entry, offset, length):
    head = entry.preload[offset:offset + length]
    return entry.disk, entry.offset + max(0, offset - len(entry.preload)), length - len(head), head


def read_span(entry, offset, length):
    if offset + length > len(entry.preload) + entry.length:
        raise ValueError("Requested range exceeds archive entry")
    disk, start, remaining, data = mapped_span(entry, offset, length)
    if remaining:
        if start + remaining > file_extent(disk):
            raise ValueError("Entry exceeds segment size")
        with disk.open("rb") as stream:
            stream.seek(start)
            data += stream.read(remaining)
    if len(data) != length:
        raise ValueError("Truncated entry")
    return data


def index_vpk(container, source, siblings=None):
    sig, version, tree_size = struct.unpack("<III", read_span(container, 0, 12))
    if sig != VPK_MAGIC or version not in (1, 2):
        raise ValueError(f"VPK signature/version {sig:#x}/{version}")
    extent = container.length + len(container.preload)
    header_size = 28 if version == 2 else 12
    data_base = header_size + tree_size
    if version == 2:
        inline_size, _, _, _ = struct.unpack("<4I", read_span(container, 12, 16))
    else:
        inline_size = extent - data_base
    if not (data_base + inline_size <= extent and inline_size >= 0):
        raise ValueError("VPK tree or inline section exceeds file size")
    tree = read_span(container, header_size, tree_size)

    cursor = 0

    def string():
        nonlocal cursor
        end = tree.index(b"\0", cursor)
        value = tree[cursor:end].decode("utf-8")
        cursor = end + 1
        return value

    while (extension := string()):
        while (folder := string()):
            while (filename := string()):
                checksum, preload_size, chunk, offset, length, end = struct.unpack_from(
                    "<IHHIIH", tree, cursor
                )
                cursor += 18
                if end != 0xFFFF or cursor + preload_size > len(tree):
                    raise ValueError(f"Invalid VPK tree entry {folder}/{filename}.{extension}")
                preload = tree[cursor:cursor + preload_size]
                cursor += preload_size
                game_path = f"{filename}.{extension}"
                if folder != " ":
                    game_path = f"{folder}/{game_path}"
                game_path = game_path.replace("\\", "/")
                disk = container.disk
                if length and chunk == INLINE:
                    if offset + length > inline_size:
                        raise ValueError(f"Inline entry outside data section: {game_path}")
                    disk, offset, length, head = mapped_span(container, offset + data_base, length)
                    preload += head
                elif length:
                    package = PurePosixPath(container.game_path)
                    chunk_name = f"{package.stem.removesuffix('_dir')}_{chunk:03}.vpk"
                    if siblings is None:
                        disk = disk.with_name(chunk_name)
                    else:
                        segment = siblings.get(package.with_name(chunk_name).as_posix().lower())
                        if segment is None or offset + length > segment.length + len(segment.preload):
                            raise ValueError(f"Nested segment missing or too short: {chunk_name}")
                        disk, offset, length, head = mapped_span(segment, offset, length)
                        preload += head
                yield Entry(container.scope, container.mount, source, game_path, disk,
                            offset, length, preload, checksum)
    if cursor != len(tree):
        raise ValueError("Unexpected trailing bytes in directory tree")


def read_entry(entry):
    data = read_span(entry, 0, len(entry.preload) + entry.length)
    if entry.checksum >= 0 and zlib.crc32(data) != entry.checksum:
        raise ValueError("CRC32 mismatch")
    return data


def walk_packages(container, source, issues, siblings=None, depth=0):
    if depth > 12:
        issues.append(("vpk-index", source, "Nested VPK depth exceeds 12"))
        return
    try:
        files = list(index_vpk(container, source, siblings))
    except (OSError, ValueError, struct.error) as error:
        issues.append(("vpk-index", source, str(error)))
        return
    yield source, files
    nested = {entry.game_path.lower(): entry for entry in files if entry.game_path.lower().endswith(".vpk")}
    for path, entry in nested.items():
        if (match := CHUNK.fullmatch(path)) and match[1] + "_dir.vpk" in nested:
            continue
        yield from walk_packages(entry, entry.location, issues, nested, depth + 1)


def blocks(data):
    _, version, _, offset, count = struct.unpack_from("<IHHII", data)
    if version != 12:
        raise ValueError(f"Source 2 resource header {version}")
    directory = 8 + offset
    for position in range(directory, directory + 12 * count, 12):
        name, relative_offset, length = struct.unpack_from("<4sII", data, position)
        start = position + 4 + relative_offset
        if start + length > len(data):
            raise ValueError(f"Truncated {name!r} block")
        yield name, start, length


def texture_references(data):
    for name, start, size in blocks(data):
        if name != b"RERL":
            continue
        offset, count = struct.unpack_from("<II", data, start)
        if offset + count * 16 > size:
            raise ValueError("Invalid RERL directory")
        for item in range(start + offset + 8, start + offset + count * 16, 16):
            address = item + struct.unpack_from("<q", data, item)[0]
            if not start <= address < start + size:
                raise ValueError("Invalid RERL string offset")
            end = data.index(b"\x00", address, start + size)
            path = data[address:end].decode("utf-8").replace("\\", "/")
            if path.lower().endswith((".vtex", TEXTURE)):
                yield path if path.lower().endswith(TEXTURE) else path + "_c"


def walk(root, scope, issues):
    def on_error(error):
        issues.append(("walk", scope, str(error)))

    for folder, dirs, names in os.walk(root, onerror=on_error):
        dirs.sort(key=str.lower)
        for name in sorted(names, key=str.lower):
            path = Path(folder) / name
            if not name.lower().endswith((".vpk", *LOOSE_TYPES)):
                continue
            relative = path.relative_to(root).as_posix()
            parts = relative.split("/")
            mount = f"{scope}/{parts[0]}"
            mount_parts = 1
            if len(parts) >= 3 and parts[0] in ("csgo_addons", "csgo_community_addons"):
                mount += f"/{parts[1]}"
                mount_parts += 1
                if parts[1] == "vpks" and len(parts) >= 4:
                    mount += f"/{parts[2]}"
                    mount_parts += 1
            if name.lower().endswith(".vpk"):
                if (match := CHUNK.fullmatch(name)) and path.with_name(match[1] + "_dir.vpk").exists():
                    continue
                try:
                    container = Entry(scope, mount, "", name, path, 0, path.stat().st_size)
                except OSError as error:
                    issues.append(("vpk-index", f"{scope}/{relative}", str(error)))
                    continue
                yield from walk_packages(container, f"{scope}/{relative}", issues)
                continue
            game_path = "/".join(parts[mount_parts:]) or parts[-1]
            if not game_path.lower().endswith((MATERIAL, TEXTURE, ".vmap", ".vmap_c", *GEOMETRY)) and not (
                RADAR.match(game_path) or NAV.match(game_path)
            ):
                continue
            try:
                yield None, [Entry(scope, mount, "", game_path, path, 0, path.stat().st_size)]
            except OSError as error:
                issues.append(("loose-file", f"{scope}/{relative}", str(error)))


def inventory(libraries, issues):
    archives = []
    roots = []
    for i, library in enumerate(libraries, 1):
        steamapps = library / "steamapps"
        manifest = steamapps / "appmanifest_730.acf"
        if not steamapps.is_dir():
            issues.append(("library", f"steam-{i}", f"Unavailable: {steamapps}"))
            continue
        if manifest.is_file():
            try:
                install = steamapps / "common" / vdf_value(manifest, "installdir")
                build = vdf_value(manifest, "buildid")
                roots.append({"library": str(library), "install": str(install), "build": build})
                for directory in ("game", "content"):
                    root = install / directory
                    if root.is_dir():
                        for path, entries in walk(root, f"steam-{i}/{directory}", issues):
                            if path is not None:
                                archives.append((path, len(entries)))
                            yield from entries
                    elif directory == "game":
                        issues.append(("install", f"steam-{i}/game", f"Unavailable: {root}"))
            except (OSError, ValueError) as error:
                issues.append(("manifest", f"steam-{i}", str(error)))
        workshop = steamapps / "workshop/content/730"
        if workshop.is_dir():
            for path, entries in walk(workshop, f"steam-{i}/workshop/730", issues):
                if path is not None:
                    archives.append((path, len(entries)))
                yield from entries
    inventory.archives = archives
    inventory.roots = roots


def resolve_texture(material, texture_path, textures):
    matches = textures.get(texture_path.lower(), ())
    same_archive = [entry for entry in matches if material.archive and entry.archive == material.archive]
    parent = material.archive.rpartition("::")[0]
    parent_archive = [entry for entry in matches if parent and entry.archive == parent]
    same_mount = [entry for entry in matches if entry.mount == material.mount]
    scopes = [f"{material.scope.split('/')[0]}/game/{name}" for name in ("csgo", "csgo_core", "core", "csgo_imported")]
    for group in (same_archive, parent_archive, same_mount,
                  *([entry for entry in matches if entry.mount == scope] for scope in scopes)):
        if group:
            return group[0]
    return matches[0] if len(matches) == 1 else None


def texture_rank(path):
    name = PurePosixPath(path.lower()).name
    color = re.search(r"(?:^|_)(?:color\d*|colour|albedo|diffuse|basecolor|base_color)(?:_|\.)", name)
    auxiliary = re.search(r"(?:^|_)(?:normal|roughness|metal|metalness|ao|mask|height|specular)(?:_|\.)", name)
    return (path.lower().startswith("materials/default/"), not color, bool(auxiliary))


def preview_batches(rows, sources, textures, cli, output, issues, threads):
    from PIL import Image, UnidentifiedImageError

    previews = output / "previews"
    previews.mkdir(exist_ok=True)
    queued = {}
    for row, material in zip(rows, sources):
        if row["status"] != "read":
            continue
        references = sorted(row["references"], key=texture_rank)
        if not references:
            row["status"] = "no-texture"
            continue
        for reference in references:
            if texture := resolve_texture(material, reference, textures):
                break
        else:
            row["status"] = "texture-missing"
            issues.append(("texture-resolve", material.location, ", ".join(references)))
            continue
        identity = f"{texture.location}:{texture.checksum}:{texture.length}"
        if texture.checksum < 0:
            identity += f":{texture.disk.stat().st_mtime_ns}"
        key = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:24]
        row.update({"texture": texture.game_path, "texture_source": texture.location,
                    "preview": f"previews/{key}.webp"})
        if key not in queued:
            queued[key] = (texture, [])
        queued[key][1].append(row)

    def apply_result(key, rows, status):
        for row in rows:
            row["status"] = status
            if status != "preview":
                row.pop("preview", None)

    pending = []
    for key, (texture, matching) in queued.items():
        preview = previews / f"{key}.webp"
        if preview.is_file():
            try:
                with Image.open(preview) as image:
                    image.verify()
                apply_result(key, matching, "preview")
                continue
            except (OSError, ValueError):
                pass
        pending.append((key, texture, matching))

    for start in range(0, len(pending), 48):
        batch = pending[start:start + 48]
        with tempfile.TemporaryDirectory(prefix="batch-", dir=output) as temp:
            raw = Path(temp, "in")
            decoded = Path(temp, "out")
            raw.mkdir()
            decoded.mkdir()
            readable = []
            for key, texture, matching in batch:
                try:
                    (raw / f"{key}.vtex_c").write_bytes(read_entry(texture))
                    readable.append((key, texture, matching))
                except (OSError, ValueError) as error:
                    apply_result(key, matching, "texture-unreadable")
                    issues.append(("texture-read", texture.location, str(error)))
            if not readable:
                continue
            try:
                process = subprocess.run(
                    [str(cli), "-i", str(raw), "-d", "-o", str(decoded), "--quiet",
                     "--threads", str(threads), "--texture_decode_flags", "ForceLDR"],
                    capture_output=True, timeout=300, text=True, errors="replace", check=False
                )
                decoder_detail = (process.stderr or process.stdout).strip()
            except (OSError, subprocess.TimeoutExpired) as error:
                decoder_detail = str(error)
            images = defaultdict(list)
            for image in decoded.rglob("*"):
                name = image.name.split(".", 1)[0].split("_", 1)[0]
                if image.is_file():
                    images[name].append(image)
            for key, texture, matching in readable:
                found = False
                for image_path in sorted(images[key], key=lambda item: (item.stem != key, len(item.name))):
                    try:
                        with Image.open(image_path) as image:
                            image.thumbnail((160, 160))
                            image.convert("RGBA").save(previews / f"{key}.tmp", "WEBP", quality=78)
                        (previews / f"{key}.tmp").replace(previews / f"{key}.webp")
                        found = True
                        break
                    except (OSError, ValueError, UnidentifiedImageError):
                        continue
                apply_result(key, matching, "preview" if found else "decode-failed")
                if not found:
                    messages = [line for line in decoder_detail.splitlines() if key in line]
                    issues.append(("texture-decode", texture.location,
                                   " | ".join(messages)[:500] or "No supported decoded image was generated"))
        passed = min(start + len(batch), len(pending))
        if not start or passed == len(pending) or (start // 48) % 10 == 0:
            print(f"Textures processed: {passed}/{len(pending)}", flush=True)


def catalog(path, rows):
    packed = [[row["path"], row["archive"] or row["mount"], row["segment"],
               row["status"], row.get("preview", ""), row.get("texture", "")]
              for row in rows]
    data = json.dumps(packed, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    path.write_text(CATALOG_HTML.replace("%%ROWS%%", data), encoding="utf-8")


CATALOG_HTML = """<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Материалы CS2</title>
<style>
body{font:16px system-ui,sans-serif;background:#191c20;color:#ebeef2;margin:0 auto;padding:24px;max-width:1450px}
h1{margin-top:0} input,select,button{font:inherit;padding:9px;color:inherit;background:#282c32;border:1px solid #687286;border-radius:4px}
input{width:min(38rem,100%);box-sizing:border-box} .filters{display:flex;flex-wrap:wrap;gap:8px}
#cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,236px),1fr));gap:12px}
article{background:#24282e;border:1px solid #383f49;border-radius:6px;overflow:hidden;padding:10px;overflow-wrap:anywhere}
img,.empty{display:block;width:100%;height:160px;object-fit:contain;background:#121417}
.empty{display:grid;place-items:center;color:#c3cbd6} p{margin:8px 0} small{color:#c3cbd6} nav{margin-top:14px;display:flex;gap:8px;align-items:center}
</style>
<main><h1>Материалы CS2</h1><p><a href="maps.html" style="color:#abd2ff">Файлы карт</a> · <a href="issues.tsv" style="color:#abd2ff">Журнал чтения</a></p>
<div class="filters"><input id="query" type="search" aria-label="Поиск" placeholder="Игровой путь, архив или текстура">
<select id="filter" aria-label="Статус"><option value="">Все материалы</option><option value="preview">С превью</option><option value="missing">Без превью</option></select></div>
<p id="count" aria-live="polite"></p><div id="cards"></div>
<nav aria-label="Страницы"><button id="prev">Назад</button><span id="page"></span><button id="next">Вперёд</button></nav>
</main>
<script type="application/json" id="inventory">%%ROWS%%</script>
<script>
const byId = id => document.getElementById(id);
const rows = JSON.parse(byId('inventory').textContent);
const labels = {'unreadable':'Материал не прочитан','texture-missing':'Текстура не найдена',
  'no-texture':'Нет ссылки на текстуру','texture-unreadable':'Текстура не прочитана',
  'decode-failed':'Ошибка декодирования','read':'Превью не построено'};
const pageSize = 60;
let current = 0;
const fragment = (tag, text) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
};
function render() {
  const terms = byId('query').value.toLowerCase().trim().split(/\\s+/).filter(Boolean);
  const filter = byId('filter').value;
  const filtered = rows.filter(row => {
    const matchesStatus = !filter || (filter === 'preview' ? row[3] === 'preview' : row[3] !== 'preview');
    const text = row.join(' ').toLowerCase();
    return matchesStatus && terms.every(term => text.includes(term));
  });
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  current = Math.min(Math.max(current, 0), pages - 1);
  byId('count').textContent = filtered.length.toLocaleString('ru') + ' из ' + rows.length.toLocaleString('ru');
  byId('page').textContent = (current + 1) + ' / ' + pages;
  byId('prev').disabled = current === 0;
  byId('next').disabled = current === pages - 1;
  const cards = filtered.slice(current * pageSize, (current + 1) * pageSize).map(row => {
    const [path, archive, segment, status, preview, texture] = row;
    const card = fragment('article');
    if (preview) {
      const image = fragment('img');
      image.loading = 'lazy';
      image.alt = 'Текстура материала';
      image.src = preview;
      card.append(image);
    } else {
      const empty = fragment('div', labels[status] || status);
      empty.className = 'empty';
      card.append(empty);
    }
    card.append(fragment('p', path), fragment('small', archive + ' · ' + segment));
    if (texture) card.append(fragment('p', texture));
    return card;
  });
  byId('cards').replaceChildren(...cards);
}
for (const id of ['query', 'filter']) byId(id).addEventListener('input', () => { current = 0; render(); });
byId('prev').addEventListener('click', () => { current -= 1; render(); });
byId('next').addEventListener('click', () => { current += 1; render(); });
render();
</script></html>"""


def map_inventory(entries, issues):
    maps = defaultdict(lambda: defaultdict(list))
    geometry = defaultdict(list)
    radar = defaultdict(list)
    navigation = defaultdict(list)
    for entry in entries:
        path = entry.game_path.lower()
        if match := MAP_SOURCE.fullmatch(path):
            maps[(entry.mount, match[1])]["geometry_root"].append(entry)
        elif path.startswith("maps/") and path.endswith(GEOMETRY):
            geometry[entry.mount].append(entry)
            if path.endswith("/world.vwrld_c"):
                maps.setdefault((entry.mount, path.removesuffix("/world.vwrld_c")), defaultdict(list))
        elif match := RADAR.fullmatch(path):
            radar[(entry.mount, match[1])].append(entry)
        elif match := NAV.fullmatch(path):
            navigation[(entry.mount, match[1])].append(entry)

    geometry_by_map = defaultdict(list)
    for mount, candidates in geometry.items():
        for entry in candidates:
            parent = entry.game_path.lower().rsplit("/", 1)[0]
            while parent != "maps":
                if (mount, parent) in maps:
                    geometry_by_map[(mount, parent)].append(entry)
                    break
                parent = parent.rsplit("/", 1)[0]

    @lru_cache(maxsize=None)
    def verified(entry):
        try:
            data = read_entry(entry)
            if not data:
                raise ValueError("Empty file")
            return True
        except (OSError, ValueError) as error:
            issues.append(("map-read", entry.location, str(error)))
            return False

    radar_layers = re.compile(r"_(?:lower|upper|spectate|level_?\d+|floor_?\d+|v?\d+)$")
    for (mount, map_path), found in sorted(maps.items()):
        stem = PurePosixPath(map_path).name
        found["geometry"] = geometry_by_map[mount, map_path]
        mounts = {mount}
        if mount.endswith("/game/csgo") and map_path == f"maps/{stem}":
            game = mount.removesuffix("/csgo")
            mounts.add(f"{game}/csgo_community_addons/{stem}")
        radar_files = []
        for (radar_mount, identifier), files in radar.items():
            if radar_mount in mounts and (identifier == stem or radar_layers.sub("", identifier) == stem):
                radar_files.extend(files)
        for entry in radar_files:
            category = "radar_config" if entry.game_path.lower().endswith(".txt") else "radar_image"
            found[category].append(entry)
        found["navigation"] = navigation[mount, map_path]
        row = {}
        unreadable = {}
        categories = ("geometry_root", "geometry", "radar_image", "radar_config", "navigation")
        for category in categories:
            checked = sorted(set(found[category]), key=lambda entry: entry.location)
            row[category] = [entry.location for entry in checked if verified(entry)]
            failures = [entry.location for entry in checked if not verified(entry)]
            if failures:
                unreadable[category] = failures
        row["missing"] = [category for category in categories[1:] if not found[category]]
        row["unreadable"] = unreadable
        yield {"mount": mount, "map": map_path, **row}


def map_report(path, maps):
    from html import escape

    labels = {"geometry_root": "Файл карты", "geometry": "Геометрия",
              "radar_image": "Изображение радара", "radar_config": "Настройки радара",
              "navigation": "Навигация"}

    def item(row, category):
        paths = row[category]
        failures = row["unreadable"].get(category, [])
        if not paths and not failures:
            return "—"
        lines = [escape(value) for value in paths]
        lines += ["Не прочитан: " + escape(value) for value in failures]
        return "<details><summary>" + str(len(lines)) + "</summary>" + "<br>".join(lines) + "</details>"

    header = """<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Файлы карт CS2</title>
<style>body{font:16px system-ui;margin:24px;color:#e8edf5;background:#191c20}
a{color:#abd2ff}input{font:inherit;padding:8px}table{border-collapse:collapse;margin:15px 0;width:100%}
th,td{text-align:left;vertical-align:top;padding:9px;border-bottom:1px solid #465061;overflow-wrap:anywhere}
td:first-child{min-width:12em} summary{cursor:pointer}thead{background:#282c32}</style>
<h1>Файлы карт CS2</h1><p><a href="index.html">Каталог материалов</a> · <a href="maps.json">JSON</a> ·
<a href="issues.tsv">Журнал чтения</a></p>
<p>Запись соответствует пути карты в одной области загрузки. Числа раскрывают пути файлов.
У исходников Hammer геометрия может находиться в самом файле карты.</p>
<input id="map-search" type="search" aria-label="Поиск по картам" placeholder="Карта или область загрузки">
<table><thead><tr><th>Карта</th>"""
    parts = [header, *(f"<th>{label}</th>" for label in labels), "<th>Отсутствует</th></tr></thead><tbody>"]
    for row in maps:
        name = escape(row["map"]) + "<br><small>" + escape(row["mount"]) + "</small>"
        missing = ", ".join(labels[category] for category in row["missing"]) or "—"
        parts.extend((f"<tr><td>{name}</td>", *(f"<td>{item(row, category)}</td>" for category in labels),
                      f"<td>{missing}</td></tr>"))
    parts.append("""</tbody></table><script>
const search = document.querySelector('#map-search');
const rows = [...document.querySelectorAll('tbody tr')];
search.addEventListener('input', () => {
  const query = search.value.toLowerCase().trim();
  for (const row of rows) row.hidden = !row.cells[0].textContent.toLowerCase().includes(query);
});
</script></html>""")
    path.write_text("".join(parts), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steam", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--cli", type=Path, help="Path to Source2Viewer-CLI")
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")
    if args.threads < 1:
        parser.error("--threads must be positive")
    if args.cli is not None and not args.cli.is_file():
        parser.error("--cli must point to an existing executable")
    args.out.mkdir(parents=True, exist_ok=True)
    issues = []
    libraries = discover(args.steam)
    entries = list(inventory(libraries, issues))
    if not entries:
        raise SystemExit("No CS2 entries found")
    textures = defaultdict(list)
    materials = []
    for entry in entries:
        if entry.game_path.lower().endswith(TEXTURE):
            textures[entry.game_path.lower()].append(entry)
        elif entry.game_path.lower().endswith(MATERIAL):
            materials.append(entry)
    materials.sort(key=lambda entry: (entry.game_path.lower(), entry.location.lower()))
    if args.limit is not None:
        ordered = [entry for entry in materials if entry.archive.endswith("/csgo/pak01_dir.vpk")]
        ordered = ordered or materials
        materials = ordered[::max(1, len(ordered) // args.limit)][:args.limit]
    maps = list(map_inventory(entries, issues))
    print(f"{len(entries)} entries, {len(materials)} materials, {len(maps)} maps", flush=True)
    rows = []
    for material in materials:
        row = {"path": material.game_path, "archive": material.archive, "mount": material.mount,
               "segment": material.disk.name, "size": material.length + len(material.preload),
               "crc32": f"{material.checksum:08x}" if material.checksum >= 0 else None,
               "references": [], "status": "read"}
        try:
            row["references"] = list(dict.fromkeys(texture_references(read_entry(material))))
        except (OSError, ValueError, struct.error) as error:
            issues.append(("material-read", material.location, str(error)))
            row["status"] = "unreadable"
        rows.append(row)
    if args.cli:
        preview_batches(rows, materials, textures, args.cli.resolve(), args.out.resolve(), issues, args.threads)
    catalog(args.out / "index.html", rows)
    map_report(args.out / "maps.html", maps)
    summary = {"libraries": [str(path) for path in libraries], "installations": inventory.roots,
               "archives": len(inventory.archives), "nested_archives": sum("::" in archive for archive, _ in inventory.archives),
               "entries": len(entries),
               "materials": len(rows), "unique_material_paths": len({row["path"].lower() for row in rows}),
               "material_status": Counter(row["status"] for row in rows), "maps": len(maps),
               "maps_missing": Counter(item for row in maps for item in row["missing"]),
               "maps_components_unreadable": Counter(item for row in maps for item in row["unreadable"]),
               "maps_with_all_components": sum(not row["missing"] and not row["unreadable"] for row in maps),
               "issues": Counter(issue[0] for issue in issues)}
    for name, value in (("summary", summary), ("materials", rows), ("maps", maps),
                        ("archives", inventory.archives)):
        (args.out / f"{name}.json").write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    with (args.out / "issues.tsv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t")
        writer.writerow(("stage", "path", "detail"))
        writer.writerows(issues)
    print(json.dumps(summary, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
