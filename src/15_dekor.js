/* На площадке хранения длинные стороны тары стоят параллельно. Для машины
   и штабеля назначение известно по самому предмету. */
function storageGroups(cover, landmarks, unit) {
  const crates=cover.filter(c=>c.kind!=='wall' && !c.courtCover);
  const storage=landmarks.filter(l=>['truck','stack','barrels'].includes(l.k));
  const near=(a,b)=>{
    const dx=Math.max(0,a.x-b.x-(b.w||1),b.x-a.x-(a.w||1));
    const dy=Math.max(0,a.y-b.y-(b.h||1),b.y-a.y-(a.h||1));
    return Math.hypot(dx,dy)*unit<=144;
  };
  return new Set(crates.filter(c=>storage.some(l=>near(c,l)) ||
    crates.some(b=>b!==c && ((c.w||1)>=(c.h||1))===((b.w||1)>=(b.h||1)) && near(c,b))));
}

/* u вдоль фасада, v в глубину стены. Координаты деталей в юнитах VMF. */
function facadeBox(emit, x, y, ux, uy, vx, vy) {
  return (u0,v0,z0,u1,v1,z1,mat,fit) => {
    const ax=x+u0*ux+v0*vx, ay=y+u0*uy+v0*vy;
    const bx=x+u1*ux+v1*vx, by=y+u1*uy+v1*vy;
    emit(Math.min(ax,bx),Math.min(ay,by),z0,Math.max(ax,bx),Math.max(ay,by),z1,mat,fit);
  };
}

/* Выбираем длинную сторону стены с ровным полом и свободным подходом. */
function chooseFrontages(rects, width, height, unit, floor, surface, occupied) {
  const candidates=[];
  for(const r of rects) {
    for(const [ox,oy,dx,dy,n,depth] of [
      [r.x,r.y-1,0,-1,r.w,r.h], [r.x,r.y+r.h,0,1,r.w,r.h],
      [r.x-1,r.y,-1,0,r.h,r.w], [r.x+r.w,r.y,1,0,r.h,r.w]
    ]) {
      if(n*unit<144 || depth*unit<48) continue;
      const tx=dx===0?1:0, ty=1-tx;
      let start=0, low=Infinity, high=-Infinity;
      function finish(end) {
        const length=(end-start)*unit;
        if(length>=144 && high+192<r.top-(r.terr?64:0)) {
          const center=(start+end)/2;
          candidates.push({r,dx,dy,tx,ty,n,depth,start,end,low,high,length,
            cx:(ox+tx*center)*unit,cy:(oy+ty*center)*unit});
        }
      }
      for(let k=0;k<n;k++) {
        const x=ox+k*tx, y=oy+k*ty;
        let z=NaN;
        for(let j=0;j<Math.ceil(64/unit);j++) {
          const xx=x+dx*j, yy=y+dy*j, i=yy*width+xx;
          if(xx<0||yy<0||xx>=width||yy>=height||!floor[i]||occupied[i]) { z=NaN; break; }
          if(!j) z=surface[i];
        }
        if(!Number.isFinite(z) || Math.max(high,z)-Math.min(low,z)>24) {
          finish(k); start=Number.isFinite(z)?k:k+1; low=Infinity; high=-Infinity;
        }
        if(Number.isFinite(z)) { low=Math.min(low,z); high=Math.max(high,z); }
      }
      finish(n);
    }
  }
  candidates.sort((a,b)=>b.length-a.length);
  const fronts=new Map();
  for(const f of candidates) {
    if(fronts.has(f.r)) continue;
    if(Array.from(fronts.values()).some(p=>Math.hypot(p.cx-f.cx,p.cy-f.cy)<400)) continue;
    fronts.set(f.r,f);
  }
  return fronts;
}

/* Простенки, ставни и перемычки занимают разные объёмы исходной стены. */
function emitFrontage(f, unit, wx, wy, bottom, top, masonry, shutter, trim, emit) {
  const {dx,dy,tx,ty,r}=f;
  const x=dx>0?r.x+r.w:r.x, y=dy>0?r.y+r.h:r.y;
  const part=facadeBox(emit,wx(x),wy(y),tx,-ty,-dx,dy);
  const width=f.n*unit, depth=f.depth*unit, pair=f.length>=256;
  const span=pair?Math.min(312,f.length-32):Math.min(144,f.length-32);
  const a=Math.round(((f.start+f.end)*unit-span)/2), b=a+span;
  const sill=Math.max(bottom+1,Math.round(pair?f.high+64:f.low-4)), head=Math.round(f.high+(pair?160:136));
  const reveal=pair?20:6;
  part(0,0,bottom,a,depth,top,masonry);
  part(b,0,bottom,width,depth,top,masonry);
  part(a,0,bottom,b,depth,sill,masonry);
  part(a,0,head,b,depth,head+16,trim);
  part(a,0,head+16,b,depth,top,masonry);
  const mid=Math.round((a+b)/2);
  if(pair) {
    part(a,reveal,sill,mid-10,depth,head,shutter,'a');
    part(mid-10,0,sill,mid+10,depth,head,masonry);
    part(mid+10,reveal,sill,b,depth,head,shutter,'a');
  } else {
    part(a,reveal,sill,mid-2,depth,head,shutter,'a');
    part(mid-2,reveal+3,sill,mid+2,depth,head,trim);
    part(mid+2,reveal,sill,b,depth,head,shutter,'a');
  }
  return pair?'windows':'loading';
}

/* Ступенчатая арка опирается на обе стены реального проёма. */
function emitPassage(d, width, height, unit, floor, wall, surface, ceiling, wx, wy, emit, jamb, lintel, frame) {
  const acrossX=d.axis==='Y', origin=acrossX?d.x:d.y;
  const row=acrossX?d.y:d.x, limit=acrossX?width:height, other=acrossX?height:width;
  if(origin<0||row<1||row>=other-1) return false;
  const index=(u,v)=>acrossX?v*width+u:u*width+v;
  let a=origin, stop=Math.min(limit,origin+d.w);
  while(a<stop&&!floor[index(a,row)]) a++;
  if(a>=stop) return false;
  let b=a+1;
  while(a>0&&floor[index(a-1,row)]) a--;
  while(b<limit&&floor[index(b,row)]) b++;
  const span=(b-a)*unit;
  if(a<1||b>=limit||span<96||span>288||a<origin-2||b>stop+2) return false;
  const thickness=Math.min(unit,32);
  if(!wall[index(a-1,row)]||!wall[index(b,row)]) return false;
  let low=Infinity, high=-Infinity, roof=Infinity;
  for(let u=a;u<b;u++) {
    for(let v=row-1;v<=row+1;v++) {
      const i=index(u,v);
      if(!floor[i]) return false;
      low=Math.min(low,surface[i]); high=Math.max(high,surface[i]); roof=Math.min(roof,ceiling[i]);
    }
  }
  if(high-low>48) return false;
  const spring=Math.round(high)+128, crown=spring+24;
  if(crown+24>roof) return false;
  const x=wx(acrossX?a:row)+(acrossX?0:(unit-thickness)/2);
  const y=wy(acrossX?row:a)-(acrossX?(unit-thickness)/2:0);
  const part=facadeBox(emit,x,y,acrossX?1:0,acrossX?0:-1,acrossX?0:1,acrossX?-1:0);
  const lip=frame?Math.min(8,Math.max(0,(span-112)/2)):0;
  if(lip>0) {
    part(0,0,Math.floor(surface[index(a,row)]),lip,thickness,spring,jamb);
    part(span-lip,0,Math.floor(surface[index(b-1,row)]),span,thickness,spring,jamb);
  }
  for(const [off,h,inset] of [[0,12,16],[12,24,28]]) {
    part(0,0,spring+off,inset,thickness,spring+h,jamb);
    part(span-inset,0,spring+off,span,thickness,spring+h,jamb);
  }
  part(0,0,crown,span,thickness,crown+24,lintel);
  return true;
}
