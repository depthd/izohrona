// node tools/proba_marshrutov.cjs
// Контрольные сцены в юнитах Source. Вершины и грани проходят тем же путём,
// что и VMF после vmfToScene; метаданные ярусов отсутствуют.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
const documentStub = {getElementById: () => ({addEventListener(){}})};
const analyze = new Function('document', read('19_progulka.js') + read('19_marshruty.js') +
  'return (scene,bounds)=>physicalRoutes(routeGeometry(scene,bounds,ПРОГУЛКА));')(documentStub);

function box(x0,y0,z0,x1,y1,z1,mat='stone') {
  const verts = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],
                 [x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  const faces = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]].map(v=>({v,mat}));
  return {poly:{verts,faces}};
}
const spawn = (cls,at) => ({cls,at,polys:[],props:{}});
const bomb = (name,volume) => ({cls:'func_bomb_target',polys:[volume],props:{targetname:'bombsite_'+name}});
const timer = performance.now();
const floor = box(0,0,-16,1024,512,0);
const t = spawn('info_player_terrorist',[80,240,2]);
const ct = spawn('info_player_counterterrorist',[944,240,2]);
const a = bomb('a',box(80,224,-4,120,270,24));
const b = bomb('b',box(900,224,-4,944,270,24));
const run = (polys,ents) => analyze({polys,ents},[0,0,1024,512]);
const open = run([floor],[t,ct,a,b]);
const paths = open.routes.T.filter(r=>r.site==='B');
assert(paths.length>=2);
const baseline = paths[0];
assert(baseline.points.every(({p})=>Math.abs(p[1]-240)<1));
assert(paths[1].points.some(({p})=>Math.abs(p[1]-240)>=72));
assert(open.cases.every(pair=>pair.hit?.time===0));

const wall = box(500,-64,-16,512,576,300);
const shut = run([floor],[t,ct,a,b,{cls:'func_door',props:{},polys:[wall]}]);
assert(shut.cases.length>0 && shut.cases.every(pair=>!pair.hit));
assert(!shut.routes.T.some(r=>r.site==='B') && !shut.routes.CT.some(r=>r.site==='A'));
const clip = run([floor,box(500,-64,-16,512,576,300,'tools/toolsplayerclip')],[t,ct,a,b]);
assert(!clip.routes.T.some(r=>r.site==='B'));
assert(clip.cases.every(pair=>pair.hit?.time===0));
// Щель 24 юнита не пропускает игрока шириной 32.
const narrow = run([floor,box(496,-64,-16,512,236,300),box(496,260,-16,512,576,300)],[t,ct,a,b]);
assert(!narrow.routes.T.some(r=>r.site==='B'));

const upper = box(0,0,128,1024,512,144);
const ctUp = spawn('info_player_counterterrorist',[944,240,146]);
const bUp = bomb('b',box(900,224,142,944,270,168));
const stacked = run([floor,upper],[t,ctUp,a,bUp]);
assert(stacked.cases.length>0 && stacked.cases.every(pair=>!pair.hit));
assert(!stacked.routes.T.some(r=>r.site==='B') && !stacked.routes.CT.some(r=>r.site==='A'));
assert(new Set(Array.from(stacked.floor).filter((_,i)=>i%3===2)).size===2);

const raised = box(512,0,-16,1024,512,144);
const ladder = box(496,212,0,512,268,136,'tools/toolsinvisibleladder');
const plain = run([floor,raised],[t,ctUp,a,bUp]);
assert(!plain.routes.T.some(r=>r.site==='B'));
const climb = run([floor,raised,ladder],[t,ctUp,a,bUp]);
const climbed = climb.routes.T.find(r=>r.site==='B');
assert(climbed?.movement['лестница']>=1.44);
assert(climbed.time>baseline.time+1);
const reverse=plain.routes.CT.find(r=>r.site==='A');
assert(reverse?.movement['спуск']>0);

// Призматический пандус поднимается со 0 до 96 юнитов за 320 по горизонтали.
const ramp=box(352,0,-16,672,512,96);
for(const p of ramp.poly.verts) if(p[0]===352 && p[2]===96) p[2]=0;
const rampB=bomb('b',box(900,224,94,944,270,120));
const slope=run([floor,ramp,box(672,0,-16,1024,512,96)],[t,ct,a,rampB]);
const uphill=slope.routes.T.find(r=>r.site==='B');
assert(uphill?.movement['подъём']>0 && uphill.time>baseline.time);

const ledge=box(512,0,-16,1024,512,40);
const ledgeB=bomb('b',box(900,224,39,944,270,64));
const jump=run([floor,ledge],[t,ct,a,ledgeB]).routes.T.find(r=>r.site==='B');
assert(jump?.movement['прыжок']>0);
const lowRoof=box(464,-32,102,544,544,120);
const low=run([floor,ledge,lowRoof],[t,ct,a,ledgeB]);
assert(!low.routes.T.some(r=>r.site==='B'));
console.log('Открытая площадка, путей',paths.length,'· закрытая дверь, контактов',shut.spots.length,
  '· два этажа, контактов',stacked.spots.length,'· плоский путь',baseline.time.toFixed(2),
  'с · с лестницей',climbed.time.toFixed(2),'с · проверка',Math.round(performance.now()-timer),'мс');
