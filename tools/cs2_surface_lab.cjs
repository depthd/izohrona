'use strict';

const fs = require('node:fs');
const path = require('node:path');

const [repoArg, outputArg] = process.argv.slice(2);
const repo = path.resolve(repoArg || path.join(__dirname, '..'));
const output = path.resolve(outputArg || 'out/cs2-palette/cs2-surface-lab.vmap');
const { toVmap, boxPoly, texAxes } = require(path.join(repo, 'core/vmap.js'));
const cases = require('./cs2_surface_cases.json');
const [fence, vent, glass, wall, blend, atlas] = cases;
const scene = { boxes: [], polys: [], points: [], camera: { pos: [744, -1170, 1000], at: [744, 242, 0] } };
const nodraw = 'tools/toolsnodraw';
const stone = 'anubis/stone_wall03';
const underlying = 'de_mirage/hr_mirage/mirage_plaster_1';
const material = value => value.replace(/^materials\//, '').replace(/\.vmat$/, '');
const bounds = (x0, y0, z0, x1, y1, z1) => ({ x0, y0, z0, x1, y1, z1 });
const box = (b, mat = stone, tile = 128) => scene.boxes.push({ ...b, mat, tex: { tile } });
const prop = (model, x, y, z) => scene.points.push({ cls: 'prop_static', at: [x, y, z], props: { model } });
const normals = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];

function panel(b, mat, face = 5, crop) {
  const poly = boxPoly(b);
  for (const [index, item] of poly.faces.entries()) {
    item.mat = index === face ? material(mat) : nodraw;
    item.tex = { rule: 'грань', size: 512 };
    if (index !== face || !crop) continue;
    const [U, V] = texAxes(normals[face]);
    const dot = (a, c) => a.reduce((sum, n, j) => sum + n * c[j], 0);
    const projections = [U, V].map(axis => item.v.map(v => dot(poly.verts[v], axis)));
    const low = projections.map(values => Math.min(...values));
    const high = projections.map(values => Math.max(...values));
    const scale = low.map((value, j) => (high[j] - value) / (512 * (crop[j + 2] - crop[j])));
    item.tex = { U: [...U, crop[0] * 512 - low[0] / scale[0]],
                 V: [...V, crop[1] * 512 - low[1] / scale[1]], scale, size: 512 };
  }
  scene.polys.push({ poly });
}

function grid(b, mat, nx, ny) {
  const verts = [];
  const faces = [];
  for (let y = 0; y <= ny; y += 1) {
    for (let x = 0; x <= nx; x += 1) {
      verts.push([b.x0 + (b.x1 - b.x0) * x / nx, b.y0 + (b.y1 - b.y0) * y / ny, b.z1]);
    }
  }
  const at = (x, y) => y * (nx + 1) + x;
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      faces.push({ v: [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)],
                   mat: material(mat), tex: { scale: .25, size: 512 } });
    }
  }
  const perimeter = [];
  for (let x = 0; x < nx; x += 1) perimeter.push(at(x, 0));
  for (let y = 0; y < ny; y += 1) perimeter.push(at(nx, y));
  for (let x = nx; x > 0; x -= 1) perimeter.push(at(x, ny));
  for (let y = ny; y > 0; y -= 1) perimeter.push(at(0, y));
  const bottom = new Map(perimeter.map(i => [i, verts.push([verts[i][0], verts[i][1], b.z0]) - 1]));
  for (let i = 0; i < perimeter.length; i += 1) {
    const a = perimeter[i], b = perimeter[(i + 1) % perimeter.length];
    faces.push({ v: [b, a, bottom.get(a), bottom.get(b)], mat: nodraw, tex: { scale: .25 } });
  }
  faces.push({ v: perimeter.map(i => bottom.get(i)).reverse(), mat: nodraw, tex: { scale: .25 } });
  scene.polys.push({ poly: { verts, faces } });
}

box(bounds(-64, -96, -24, 1536, 880, 0), underlying);

panel(bounds(24, 108, 24, 176, 112, 160), fence.materials[0]);
prop(fence.models[0], 304, 108, 16);
box(bounds(20, 200, 0, 400, 212, 184));

box(bounds(536, 110, 0, 684, 128, 192));
panel(bounds(558, 106, 52, 662, 109, 156), vent.materials[0]);
box(bounds(706, 110, 0, 744, 128, 192));
box(bounds(816, 110, 0, 874, 128, 192));
box(bounds(744, 110, 96, 816, 128, 192));
prop(vent.models[0], 922, 108, 68);

box(bounds(1060, 194, 0, 1458, 206, 192), underlying);
for (const [i, mat] of glass.materials.entries()) {
  const x = 1080 + i * 172;
  panel(bounds(x + 8, 105, 40, x + 136, 108, 152), mat);
  box(bounds(x, 103, 32, x + 144, 114, 40));
  box(bounds(x, 103, 152, x + 144, 114, 160));
  box(bounds(x, 103, 40, x + 8, 114, 152));
  box(bounds(x + 136, 103, 40, x + 144, 114, 152));
}

box(bounds(24, 636, 0, 176, 653, 160), material(wall.materials[0]));
box(bounds(210, 636, 0, 362, 653, 160), material(wall.materials[0]));
panel(bounds(226, 632, 16, 344, 635, 144), wall.materials[1]);

panel(bounds(520, 536, 0, 688, 728, 8), blend.materials[0], 0);
grid(bounds(712, 536, 0, 952, 728, 8), blend.materials[0], 6, 4);

panel(bounds(1072, 632, 18, 1232, 636, 178), atlas.materials[0]);
panel(bounds(1264, 632, 18, 1424, 636, 178), atlas.materials[0], 5, [.26, .26, .74, .74]);

scene.points.push({ cls: 'light_environment', at: [700, 360, 512], angles: [48, 225, 0],
                    props: { brightness: 2.43, skyintensity: .9, color: '252 238 214' } },
                  { cls: 'env_sky', at: [0, 0, 0], props: { skyname: 'materials/dev/default_sky.vmat' } });

const sample = fs.readFileSync(path.join(repo, 'data/obrazec.vmap.txt'), 'utf8');
const sizes = JSON.parse(fs.readFileSync(path.join(repo, 'data/tekstury_tochek.json'), 'utf8'));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, toVmap(scene, sample, 206730, sizes), 'utf8');
console.log(output);
