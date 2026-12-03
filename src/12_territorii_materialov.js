/* Отделка портового квартала. Пути сверены с изображениями из csgo/pak01.
   Комплект выбирается до печати брашей и загрузки библиотеки во вьювере. */
const PLACE_FINISHES = (() => {
  const ashlar = 'de_inferno/stone/inferno_stone_wall_01';
  const limestone = 'anubis/sandstone01';
  const wood = 'de_inferno/wood/inferno_wood_floor_01';
  const iron = 'de_train/hr_train_s2/metal/hrts2_metal_panelling_02';
  const plaster = 'cs_italy/plaster/italy_plaster_01';
  const brick = 'de_inferno/brick/inferno_brick_02';
  const set = (name, wall, floor, cover, trim, accent = trim) =>
    ({name, wall, floor, cover, trim, accent});
  return {
    court: set('Известковый двор', plaster, 'anubis/hr_stone_ground03b_sand', wood, limestone),
    market: set('Крытый рынок', 'anubis/mudbrick02', 'de_inferno/tile/inferno_tile_floor_04',
      'anubis/models/market/wood_planks_4', limestone),
    arcade: set('Аркада', ashlar, 'cs_italy/cobblestone/italy_cobblestone_01', wood, limestone),
    square: set('Мощёная площадь', 'anubis/hr_stone_wall05_wall02',
      'de_inferno/ground/inferno_stone_floor_01', iron, limestone),
    gallery: set('Галерея', 'de_mirage/hr_mirage/mirage_plaster_1', wood, limestone, ashlar),
    depot: set('Погрузочный двор', brick, 'de_nuke/hr_nuke/hr_asphalt_001', wood, iron,
      'de_train/hr_train_s2/metal/hrts2_metal_panelling_01'),
    stores: set('Склад', 'de_mirage/brick/cinderblock_1a',
      'concrete/hr_c/hr_concrete_floor_001', wood, iron),
    terrace: set('Терракотовая терраса', 'de_inferno/plaster/inferno_plaster_facade_01_basic',
      'de_inferno/ground/inferno_herringbone_ground_01', wood, limestone, 'de_inferno/ground/inferno_tile_trim_01')
  };
})();

function landmarkFinish(kind, finish) {
  if(kind==='barrels' || kind==='truck') return PLACE_FINISHES.depot.trim;
  if(kind==='pillar' || kind==='wallg') return finish.wall;
  if(kind==='deck' || kind==='canopy') return PLACE_FINISHES.gallery.floor;
  return finish.cover;
}

function planPlaceFinishes(cur, zones, width, height) {
  const {court, market, arcade, square, gallery, depot, stores, terrace} = PLACE_FINISHES;
  const sets = Object.values(PLACE_FINISHES);
  const regions = [court, market, arcade, square, terrace, depot, stores];
  const anchor = {BombsiteA:terrace, BombsiteB:depot, CTSpawn:stores, TSpawn:court, Middle:square};
  const use = {truck:[depot,stores], barrels:[stores,depot], stack:[market,stores],
    crate1:[market,gallery], canopy:[market,arcade], pillar:[arcade,gallery],
    deck:[gallery,market], wallg:[court,arcade]};
  const chosen = [];
  const places = cur.places;
  const zoneAt = i => regions[REGOF[zones.zid[i]]] || square;
  const list = places?.list || [];
  // Именованные узлы сохраняют назначение. Соседи подбирают прежде всего
  // другую кладку, затем подходящий помещению комплект, затем другой настил.
  const ordered = list.slice().sort((a,b) => Number(!!anchor[b.им])-Number(!!anchor[a.им]) ||
    b.area-a.area || a.id-b.id);
  for (const p of ordered) {
    const local = zoneAt(p.y*width+p.x);
    const narrow = Math.max(p.w,p.h) >= 2*Math.min(p.w,p.h);
    const indoor = cur.plan?.tun?.[p.y*width+p.x];
    const preference = [...new Set([...(use[p.lm] || (indoor ? [gallery,stores] : narrow ? [arcade,gallery] : [])),
      local, court, market, stores, square, gallery, arcade])];
    const neighbors = [...p.nb].map(id => chosen[id]).filter(Boolean);
    const score = (s,i) => i + neighbors.reduce((cost,n) =>
      cost + (n.wall===s.wall ? 40 : 0) + (n.floor===s.floor ? 4 : 0), 0);
    chosen[p.id] = anchor[p.им] || preference.reduce((best,s,i) =>
      score(s,i)<score(best,preference.indexOf(best)) ? s : best);
  }
  const count = width*height, ground = new Uint8Array(count);
  const at = i => chosen[places?.pid[i]] || zoneAt(i);
  for (let i=0;i<count;i++) if (cur.g[i]) ground[i]=sets.indexOf(at(i));

  // У узкой двери есть поперечный каменный порог. Замеряем фактический
  // просвет в растре и проверяем разные помещения по обе стороны.
  const floorPaths = [...sets.map(s=>s.floor), court.trim];
  const threshold = sets.length;
  const cell = cur.CELL || CELL;
  const depth = Math.max(1,Math.round(96/cell));
  const inside = (x,y) => x>=0 && x<width && y>=0 && y<height;
  const open = (x,y) => inside(x,y) && cur.g[y*width+x];
  for (const d of cur.plan?.doors || []) {
    const dx = Number(d.axis==='Y'), dy=1-dx;
    let x=d.x, y=d.y;
    for (let k=0;k<d.w && !open(x,y);k++) { x+=dx; y+=dy; }
    if (!open(x,y)) continue;
    while (open(x-dx,y-dy)) { x-=dx; y-=dy; }
    let span=1;
    while (open(x+span*dx,y+span*dy)) span++;
    if (span*cell>192 || span*cell<64) continue;
    const cx=x+(span>>1)*dx, cy=y+(span>>1)*dy;
    if (!open(cx-depth*dy,cy-depth*dx) || !open(cx+depth*dy,cy+depth*dx)) continue;
    const near=at((cy-depth*dx)*width+cx-depth*dy), far=at((cy+depth*dx)*width+cx+depth*dy);
    if (near===far) continue;
    for(let k=0;k<span;k++) {
      const sx=x+k*dx, sy=y+k*dy;
      ground[sy*width+sx]=threshold;
      // Подводим оба настила к порогу даже при косой границе клеток места.
      for(const sign of [-1,1]) {
        const key=sets.indexOf(sign<0 ? near : far);
        for(let d=1;d<=depth;d++) {
          const xx=sx+sign*d*dy, yy=sy+sign*d*dx, i=yy*width+xx;
          if(!open(xx,yy) || ground[i]===threshold || (at(i)!==near && at(i)!==far)) break;
          ground[i]=key;
        }
      }
    }
  }

  // Улица определяет обе стороны стены независимо. Сначала голосует весь
  // непрерывный прямой фасад между поворотами, затем каждый браш читает его.
  const edge = [new Uint8Array(count), new Uint8Array(count), new Uint8Array(count), new Uint8Array(count)];
  const directions = [[-1,0],[1,0],[0,-1],[0,1]];
  function winner(votes) {
    let best=0;
    for(let i=1;i<votes.length;i++) if(votes[i]>votes[best]) best=i;
    return best;
  }
  for(const [side,[dx,dy]] of directions.entries()) {
    const tx=Math.abs(dy), ty=Math.abs(dx), step=ty*width+tx;
    const onEdge=(x,y)=>inside(x,y) && !open(x,y) && open(x+dx,y+dy);
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      if(!onEdge(x,y) || onEdge(x-tx,y-ty)) continue;
      const votes=new Uint32Array(sets.length+1), start=y*width+x;
      let len=0;
      while(onEdge(x+len*tx,y+len*ty)) {
        const neighbor=start+len*step+dy*width+dx;
        votes[sets.indexOf(at(neighbor))+1]++;
        len++;
      }
      const owner=winner(votes);
      for(let k=0;k<len;k++) edge[side][start+k*step]=owner;
    }
  }
  function wall(x,y,w,h, fallback) {
    const faces=directions.map(([dx,dy],side)=>{
      const start=(y+(dy>0?h-1:0))*width+x+(dx>0?w-1:0);
      const step=dx?width:1, len=dx?h:w, votes=new Uint32Array(sets.length+1);
      for(let k=0;k<len;k++){ const owner=edge[side][start+k*step]; if(owner) votes[owner]++; }
      return sets[winner(votes)-1]?.wall;
    });
    const main=faces.find(Boolean) || fallback.wall;
    return {t:{p:fallback.trim,s:8},w:{p:main,s:8},b:{p:main,s:8},
      sides:faces.map(p=>p||main)};
  }
  return {at, region:z=>regions[REGOF[z]] || square, ground, floorPaths, wall};
}
