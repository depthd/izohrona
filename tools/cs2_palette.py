"""Build a map-making palette from a local CS2 audit and an Izokhrona export."""

import argparse
import csv
import json
import os
import re
import struct
import subprocess
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

from cs2_audit import blocks, discover, inventory, read_entry


MAPS = ("de_ancient", "de_anubis", "de_dust2", "de_inferno", "de_mirage",
        "de_nuke", "de_overpass", "de_train", "cs_italy")
EXCLUDED = re.compile(
    r"(?:^|/)(?:agents?|characters?|weapons?|weapon_skins?|skins?|paintkits?|stickers?|"
    r"sprays?|patches|gloves?|wearables?|inventory(?:_items)?|"
    r"weapon_customization|weapon_cases|weapon_fx|music_kits|collectibles|pins(?:_series_\d+)?|"
    r"panorama|hud|ui)(?=/|_|$)"
)
COLLECTIBLE_GRAFFITI = re.compile(r"^(?:materials/)?(?:graffiti|sprays)/")
TAGS = {
    "Решётки и заборы": r"fenc|chainlink|chain_link|wire_?mesh|barbwire|grate|grill",
    "Венты": r"(?:^|[/_.])vents?(?:[_.0-9/]|$)|ventilat|louv|airduct|air_duct|airvent",
    "Окна и стекло": r"window|glass|glaz|stained",
    "Стены": r"wall|plaster|brick|concrete|stucco|sandstone|facade|masonry",
    "Пол и грунт": r"floor|ground|road|tile|dirt|asphalt|paving|sidewalk|terrain|gravel|pavement",
    "Дерево": r"wood|plank|timber|plywood",
    "Металл": r"metal|steel|iron|alumin",
    "Кровля и потолки": r"ceiling|roof|shingle",
    "Декали": r"decal|overlay|leak|graffiti",
    "Тримы и атласы": r"trim|atlas|sheet",
    "Смешивание": r"(?:^|[/_.])blend|transition|vertexpaint",
    "Жидкости": r"(?:^|[/_.])water|liquid|puddle",
    "Растительность": r"foliage|vegetation|grass|leaves|ivy|bush|bark",
    "Небо, свет и эффекты": r"skybox|skydome|emissive|lightcard|effects/|/fx/",
    "Служебные": r"^materials/(?:tools|editor|dev)/",
}
TAG_PATTERNS = [(name, re.compile(pattern)) for name, pattern in TAGS.items()]
EXPERIMENTS = {
    "Решётки и заборы": re.compile(r"chain.?link|fence|grate|wire.?mesh"),
    "Венты": re.compile(TAGS["Венты"]),
    "Окна и стекло": re.compile(TAGS["Окна и стекло"]),
    "Стены": re.compile(r"plaster|brick|concrete|stone|wall"),
    "Смешивание": re.compile(TAGS["Смешивание"]),
    "Декали": re.compile(TAGS["Декали"]),
    "Тримы и атласы": re.compile(TAGS["Тримы и атласы"]),
}
SOURCE = re.compile(r"^steam-\d+/game/(?:csgo|core|csgo_core|csgo_lv|csgo_imported)(?:/|$)")


def references(entry):
    data = read_entry(entry)
    for kind, start, size in blocks(data):
        if kind != b"RERL":
            continue
        offset, count = struct.unpack_from("<II", data, start)
        if offset + count * 16 > size:
            raise ValueError(f"Invalid RERL directory: {entry.location}")
        for item in range(start + offset + 8, start + offset + count * 16, 16):
            address = item + struct.unpack_from("<q", data, item)[0]
            if not start <= address < start + size:
                raise ValueError(f"Invalid RERL string: {entry.location}")
            end = data.index(b"\0", address, start + size)
            path = data[address:end].decode("utf-8").replace("\\", "/").lower()
            yield path if path.endswith("_c") else path + "_c"


def cli_dump(cli, archive, path):
    p = subprocess.run([str(cli), "-i", str(archive), "-f", path, "--block", "DATA"],
                       capture_output=True, encoding="utf-8", errors="replace", timeout=40, check=False)
    if p.returncode != 0:
        raise ValueError((p.stderr or p.stdout).strip()[:300])
    return p.stdout


def export_faces(path):
    text = path.read_text(encoding="utf-8")
    field = re.compile(
        r'"materials"\s+"string_array"\s*\[([^\]]*)\]|'
        r'"name"\s+"string"\s+"materialindex:0"[^{}]*?"data"\s+"int_array"\s*\[([^\]]*)\]'
    )
    faces = Counter()
    materials = None
    for match in field.finditer(text):
        if match[1] is not None:
            if materials is not None:
                raise ValueError("Material index stream missing in VMAP")
            materials = re.findall(r'"([^"]+\.vmat)"', match[1])
        elif materials is None:
            raise ValueError("Material index stream lacks a material array")
        else:
            for value, count in Counter(re.findall(r'"(\d+)"', match[2])).items():
                faces[materials[int(value)].lower() + "_c"] += count
            materials = None
    if materials is not None or not faces:
        raise ValueError("VMAP has an incomplete material index stream")
    return faces


def world_materials(entries, cli, issues):
    evidence = defaultdict(Counter)
    scenes = defaultdict(Counter)
    prop_evidence = defaultdict(set)
    by_archive = defaultdict(dict)
    for entry in entries:
        if entry.archive:
            by_archive[entry.archive][entry.game_path.lower()] = entry
    for name in MAPS:
        candidates = [files for archive, files in by_archive.items()
                      if SOURCE.match(archive) and archive.endswith(f"/csgo/maps/{name}.vpk")]
        if not candidates:
            issues.append(("map", name, "VPK missing"))
            continue
        for files in candidates:
            nodes = [entry for path, entry in files.items()
                     if path.startswith(f"maps/{name}/worldnodes/") and path.endswith(".vwnod_c")]
            if not nodes:
                issues.append(("map", name, "WorldNode missing"))
            visited = set()
            for node in nodes:
                try:
                    dump = cli_dump(cli, node.disk, node.game_path)
                    block = re.search(r"^\tm_sceneObjects\s*=\s*\[(.*?)^\t\]", dump, re.M | re.S)
                    if not block:
                        raise ValueError("m_sceneObjects missing")
                    models = re.findall(r'm_renderableModel\s*=\s*resource:"([^"]+)"', block[1])
                    for model_path in models:
                        key = model_path.lower() + "_c"
                        if key in visited:
                            continue
                        visited.add(key)
                        if not key.startswith(f"maps/{name}/worldnodes/"):
                            prop_evidence[key].add(name)
                            continue
                        if key not in files:
                            issues.append(("model", key, "Scene model missing from map archive"))
                            continue
                        scenes[name]["world_models"] += 1
                        model = files[key]
                        try:
                            model_refs = set(references(model))
                            for mesh in model_refs.copy():
                                if mesh.endswith(".vmesh_c") and mesh in files:
                                    model_refs.update(references(files[mesh]))
                        except (OSError, ValueError, struct.error) as error:
                            issues.append(("model-read", key, str(error)))
                            continue
                        for material in model_refs:
                            if material.endswith(".vmat_c"):
                                evidence[material][name] += 1
                    for path in references(node):
                        if path.startswith("models/") and path.endswith(".vmdl_c"):
                            prop_evidence[path].add(name)
                    scenes[name]["nodes"] += 1
                except (OSError, ValueError, subprocess.SubprocessError, struct.error) as error:
                    issues.append(("world-node", node.location, str(error)))
    return evidence, scenes, prop_evidence


def origin(row):
    if SOURCE.match(row["mount"]):
        return "Штатные файлы"
    if "/game/csgo_community_addons/" in row["mount"]:
        return "Официальные аддоны"
    return "Локальные аддоны и Workshop"


def classify(rows, evidence, faces, preview_base):
    output = []
    excluded = Counter()
    for row in rows:
        path = row["path"].lower()
        if match := EXCLUDED.search(path):
            excluded[match[0].strip("/")] += 1
            continue
        if COLLECTIBLE_GRAFFITI.search(path) and path not in evidence:
            excluded["graffiti"] += 1
            continue
        tags = [label for label, pattern in TAG_PATTERNS if pattern.search(path)]
        if not path.startswith("materials/") and not tags and path not in evidence and path not in faces:
            tags = ["Разобрать вручную"]
        row = dict(row, tags=tags or ["Прочие поверхности"], origin=origin(row),
                   world=dict(evidence.get(path, {})), export_faces=faces.get(path, 0))
        if row.get("preview"):
            row["preview"] = preview_base + "/" + row["preview"]
        output.append(row)
    return output, excluded


def parse_material(dump):
    shader = re.search(r'm_shaderName\s*=\s*"([^"]+)"', dump)
    if not shader:
        raise ValueError("m_shaderName missing")
    numbers = {name: int(number) for name, number in re.findall(
        r'm_name\s*=\s*"(F_[^"]+)"\s*m_nValue\s*=\s*(-?\d+)', dump
    ) if int(number) != 0}
    textures = dict(re.findall(
        r'm_name\s*=\s*"(g_t[^"]+)"\s*m_pValue\s*=\s*resource:"([^"]+)"', dump
    ))
    return dict(shader=shader[1], flags=numbers, textures=textures)


def preview_details(rows, lookup, cli, issues):
    selected = {}
    for tag, pattern in EXPERIMENTS.items():
        hits = [row for row in rows if row["origin"] == "Штатные файлы" and row.get("preview")
                and tag in row["tags"] and pattern.search(row["path"])
                and "/tools/" not in row["path"] and "/editor/" not in row["path"]]
        hits.sort(key=lambda row: (not row["world"], not row["export_faces"],
                                   -len(row["world"]), len(row["path"])))
        # A map-backed sample and different names toward the top of each family.
        used = set()
        for row in hits:
            name = PurePosixPath(row["path"]).name
            key = re.sub(r"[\d_]+(?=\.)", "", name)
            if key in used:
                continue
            used.add(key)
            selected[(row["archive"], row["path"])] = row
            if len(used) == 12:
                break

    def inspect(row):
        entry = lookup[(row["archive"], row["path"])]
        # Reconstruct the package directory name from the physical segment path.
        package = entry.disk.with_name(row["archive"].rsplit("/", 1)[-1])
        try:
            row["details"] = parse_material(cli_dump(cli, package, entry.game_path))
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            return ("material-data", entry.location, str(error))
        return None

    with ThreadPoolExecutor(max_workers=8) as executor:
        for error in executor.map(inspect, selected.values()):
            if error:
                issues.append(error)
    return [row for row in selected.values() if "details" in row]


def props(entries, prop_evidence):
    result = []
    for entry in entries:
        path = entry.game_path.lower()
        if not SOURCE.match(entry.mount) or not path.startswith("models/") or not path.endswith(".vmdl_c"):
            continue
        if EXCLUDED.search(path) or re.search(r"/(?:debris|gibs)/|(?:_broken|_gib|_shard|_lod)\d*\.", path):
            continue
        labels = [tag for tag in ("Венты", "Окна и стекло", "Решётки и заборы")
                  if EXPERIMENTS[tag].search(path)]
        if labels:
            result.append(dict(path=path.removesuffix("_c"), tags=labels, archive=entry.archive,
                               maps=sorted(prop_evidence[path])))
    return sorted(result, key=lambda row: (not row["maps"], row["path"]))


def write_catalog(path, rows, models, cases, template):
    rows = sorted(rows, key=lambda row: (not row.get("details"), not row["world"], not row["export_faces"],
                                        row["path"].lower(), row["archive"]))
    data = {"materialRows": [
        {"path": row["path"].removesuffix("_c"), "archive": row["archive"] or row["mount"],
         "tags": row["tags"], "maps": sorted(row["world"]), "faces": row["export_faces"],
         "origin": row["origin"], **{key: row[key] for key in ("details", "preview", "texture") if key in row}}
        for row in rows
    ], "modelRows": [dict(row, origin="Штатные файлы") for row in models], "tests": cases}
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    path.write_text(template.read_text(encoding="utf-8").replace("%%DATA%%", encoded), encoding="utf-8")


def portable_evidence(rows):
    evidence = {}
    ordered = sorted(rows, key=lambda row: (row["origin"] != "Штатные файлы",
                                            not row.get("details"), row["archive"]))
    for row in ordered:
        if row["origin"] == "Локальные аддоны и Workshop":
            continue
        if not (row["world"] or row["export_faces"] or row.get("details")):
            continue
        path = row["path"].removesuffix("_c")
        if path not in evidence:
            evidence[path] = {
                "material": path,
                "source": row["archive"] or row["mount"],
                "maps": sorted(row["world"]),
                "export_faces": row["export_faces"],
                "tags": row["tags"],
                **({"details": row["details"]} if row.get("details") else {}),
            }
    return [evidence[path] for path in sorted(evidence)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit", type=Path, required=True)
    parser.add_argument("--export", type=Path, required=True)
    parser.add_argument("--cli", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--steam", type=Path)
    args = parser.parse_args()
    tools_path = Path(__file__).parent
    cases = json.loads((tools_path / "cs2_surface_cases.json").read_text(encoding="utf-8"))
    issues = []
    entries = list(inventory(discover(args.steam), issues))
    world, scenes, prop_evidence = world_materials(entries, args.cli.resolve(), issues)
    faces = export_faces(args.export)
    raw = json.loads((args.audit / "materials.json").read_text(encoding="utf-8"))
    preview_base = Path(os.path.relpath(args.audit.resolve(), args.out.resolve())).as_posix()
    rows, excluded = classify(raw, world, faces, preview_base)
    lookup = {(entry.archive, entry.game_path): entry for entry in entries if entry.game_path.endswith(".vmat_c")}
    checked = preview_details(rows, lookup, args.cli.resolve(), issues)
    models = props(entries, prop_evidence)
    found = {row["path"].lower() for row in rows}
    known_models = {row["path"] for row in models}
    for case in cases:
        for path in case["materials"]:
            if path + "_c" not in found:
                raise ValueError(f"Unknown test material: {path}")
        for path in case.get("models", []):
            if path not in known_models:
                raise ValueError(f"Unknown test model: {path}")
    missing = [{"path": path.removesuffix("_c"), "faces": number}
               for path, number in faces.most_common() if path not in found]
    summary = dict(source_materials=len(raw), kept=len(rows), excluded=sum(excluded.values()),
                   unique_paths=len({row["path"].lower() for row in rows}),
                   worlds=scenes, world_materials=len(world),
                   world_materials_in_palette=len(world.keys() & found), export_faces=sum(faces.values()),
                   export_materials=len(faces), export_missing=missing, shader_metadata=len(checked),
                   model_candidates=len(models), by_origin=Counter(row["origin"] for row in rows),
                   issues=Counter(row[0] for row in issues))
    args.out.mkdir(parents=True, exist_ok=True)
    write_catalog(args.out / "index.html", rows, models, cases, tools_path / "cs2_palette.html")
    for name, data in (("summary", summary), ("palette", rows), ("examples", checked), ("models", models)):
        (args.out / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    (args.out / "material-evidence.json").write_text(
        json.dumps(portable_evidence(rows), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    with (args.out / "issues.tsv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t")
        writer.writerow(("stage", "path", "detail"))
        writer.writerows(issues)
    print(json.dumps(summary, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
