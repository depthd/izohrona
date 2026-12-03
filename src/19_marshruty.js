/* Маршруты только для открытой карты. В воркер передаются выпуклые тела
   из той же сцены, что и в прогулку, без текстур, рендера и разметки ярусов. */
function routeGeometry(scene, bounds, geometry) {
  function brush({poly}) {
    const faces = geometry.грани(poly);
    const all = re => faces.every(f => re.test(f.мат));
    return {
      box: geometry.габарит(poly.verts),
      planes: faces.map(f => [...f.n, f.d]),
      ladder: all(/invisibleladder|toolsladder/i),
      clip: all(/clip|invisibleladder|toolsladder/i),
      tool: all(/tools\/|postprocess/i)
    };
  }
  const solids = scene.polys.map(brush), starts = {T:[], CT:[]}, sites = {};
  for (const e of scene.ents) {
    if (e.cls === 'info_player_terrorist') starts.T.push(e.at);
    if (e.cls === 'info_player_counterterrorist') starts.CT.push(e.at);
    if (e.cls === 'func_bomb_target') {
      const match = /bombsite_([ab])/i.exec(e.props?.targetname || '');
      const site = match ? match[1].toUpperCase() : sites.A ? 'B' : 'A';
      (sites[site] ||= []).push(...e.polys.map(brush));
    }
    // Кистевая дверь в исходном закрытом положении, как она напечатана в VMF.
    if (/^(func_door(_rotating)?|func_brush|func_detail|func_ladder)$/.test(e.cls)) {
      for (const p of e.polys) {
        const b = brush(p);
        if (e.cls === 'func_ladder') b.ladder = b.clip = true;
        solids.push(b);
      }
    }
  }
  return {bounds, solids, starts, sites};
}

function physicalRoutes(input, progress = () => {}) {
  const started = performance.now(), {bounds,solids,starts,sites} = input;
  const step = 32, radius = 16, height = 72, eye = 64, speed = 250, eps = .02;
  const nx = Math.ceil((bounds[2]-bounds[0])/step), ny = Math.ceil((bounds[3]-bounds[1])/step);
  function budget(ok) {
    if (!ok || performance.now()-started > 25000)
      throw Error('Исчерпан бюджет анализа. Для этой карты результат не рассчитан.');
  }
  budget(nx > 0 && ny > 0 && nx*ny <= 120000 && solids.length <= 50000);
  const cell = 128, padding = 64;
  const bx = x => Math.floor((x-bounds[0]+padding)/cell);
  const by = y => Math.floor((y-bounds[1]+padding)/cell);
  const bw = bx(bounds[2]+padding)+1, bh = by(bounds[3]+padding)+1;
  const buckets = Array.from({length:bw*bh}, () => []);
  const bucket = (x,y) => buckets[by(y)*bw+bx(x)] || [];
  const ladders = [];
  let references = 0;
  for (const b of solids) {
    if (b.ladder) { ladders.push(b); continue; }
    const a = b.box;
    b.oblique = b.planes.filter(p => Math.max(Math.abs(p[0]),Math.abs(p[1]),Math.abs(p[2])) < 1-1e-10);
    for (const p of b.oblique) p[4] = radius*(Math.abs(p[0])+Math.abs(p[1])) + Math.max(0,-height*p[2]);
    for (let j=Math.max(0,by(a[1]-padding)); j<=Math.min(bh-1,by(a[4]+padding)); j++) {
      for (let i=Math.max(0,bx(a[0]-padding)); i<=Math.min(bw-1,bx(a[3]+padding)); i++) {
        if (++references > 2500000) budget(false);
        buckets[j*bw+i].push(b);
      }
    }
  }
  // Вертикальная прямая в пространстве расширенных брашей. Верх каждого
  // свободного интервала может служить опорой, включая нижние этажи под плитой.
  function floors(x,y) {
    const blocked = [], tops = [];
    for (const b of bucket(x,y)) {
      const a = b.box;
      if (x<=a[0]-radius+eps || x>=a[3]+radius-eps || y<=a[1]-radius+eps || y>=a[4]+radius-eps) continue;
      let lo=a[2]-height, hi=a[5], normal=1;
      for (const p of b.oblique) {
        const d=p[3]+p[4]-x*p[0]-y*p[1];
        if (p[2]>.000001 && d/p[2]<hi) { hi=d/p[2]; normal=p[2]; }
        else if (p[2]<-.000001) lo=Math.max(lo,d/p[2]);
        else if (Math.abs(p[2])<=.000001 && d<=eps) {lo=Infinity; break;}
      }
      if (lo>=hi-eps) continue;
      blocked.push([lo,hi]);
      if (!b.tool && normal>=.70) tops.push(hi);
    }
    const result=[];
    for (const z of tops) {
      if (!blocked.some(a=>z>a[0]+eps && z<a[1]-eps) && !result.some(h=>Math.abs(h-z)<eps)) result.push(z);
    }
    return result;
  }

  // Отсечение отрезка плоскостями выпуклого браша. Для движения берём
  // сумму браша с габаритом игрока; для взгляда — исходные плоскости.
  function intersects(b,a,end,body) {
    const box=b.box, r=body?radius:0, h=body?height:0;
    let lo=0, hi=1;
    for (let k=0;k<3;k++) {
      const min=box[k]-(k<2?r:h)+eps, max=box[k+3]+(k<2?r:0)-eps;
      const delta=end[k]-a[k];
      if (Math.abs(delta)<1e-9) { if (a[k]<=min || a[k]>=max) return false; }
      else {
        const t=(min-a[k])/delta, u=(max-a[k])/delta;
        lo=Math.max(lo,Math.min(t,u)); hi=Math.min(hi,Math.max(t,u));
        if (lo>=hi) return false;
      }
    }
    for (const p of b.oblique) {
      const d=p[3]+(body?p[4]:0)-eps-(p[0]*a[0]+p[1]*a[1]+p[2]*a[2]);
      const v=p[0]*(end[0]-a[0])+p[1]*(end[1]-a[1])+p[2]*(end[2]-a[2]);
      if (Math.abs(v)<1e-9) { if (d<=0) return false; }
      else if (v>0) hi=Math.min(hi,d/v); else lo=Math.max(lo,d/v);
      if (lo>=hi) return false;
    }
    return true;
  }
  const mix=(a,b,t)=>a.map((v,k)=>v+(b[k]-v)*t);
  const xy=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  function clear(a,b,body=true) {
    // Половина сегмента + радиус игрока укладываются в padding индекса.
    const count=Math.max(1,Math.ceil(Math.max(Math.abs(b[0]-a[0]),Math.abs(b[1]-a[1]))/80));
    let p=a;
    for (let i=1;i<=count;i++) {
      const q=i===count?b:mix(a,b,i/count);
      const near=bucket((p[0]+q[0])/2,(p[1]+q[1])/2);
      for (const solid of near) if ((body || !solid.clip) && intersects(solid,p,q,body)) return false;
      p=q;
    }
    return true;
  }
  const visible=(a,b)=>clear([a[0],a[1],a[2]+eye],[b[0],b[1],b[2]+eye],false);
  const columns = Array.from({length:nx*ny},()=>[]), nodes=[], links=[];
  const addNode=p=>{const id=nodes.length; nodes.push(p); links.push([]); return id;};
  for (let j=0;j<ny;j++) {
    budget(nodes.length < 110000);
    for (let i=0;i<nx;i++) {
      const x=bounds[0]+(i+.5)*step, y=bounds[1]+(j+.5)*step;
      for (const z of floors(x,y)) columns[j*nx+i].push(addNode([x,y,z]));
    }
  }
  function nearby(p,reach) {
    const i=Math.floor((p[0]-bounds[0])/step), j=Math.floor((p[1]-bounds[1])/step), n=Math.ceil(reach/step);
    const ids=[];
    for (let y=Math.max(0,j-n); y<=Math.min(ny-1,j+n); y++)
      for (let x=Math.max(0,i-n); x<=Math.min(nx-1,i+n); x++)
        for (const id of columns[y*nx+x]) if (xy(nodes[id],p)<=reach) ids.push(id);
    return ids;
  }
  let linkCount=0, trialCount=0;
  function link(from,to,kind,time,via) {
    if (++linkCount>900000) budget(false);
    links[from].push({to,kind,time,via});
  }
  function arc(a,b) {
    // Обычный прыжок из прогулки. Для выступа разрешён запоздалый
    // горизонтальный старт, только если оставшейся скорости хватает до посадки.
    const dz=b[2]-a[2], v=301.993, g=800, disc=v*v-2*g*dz;
    if (dz>54.5 || disc<0) return null;
    const time=(v+Math.sqrt(disc))/g, length=xy(a,b);
    for (const delay of [0, Math.max(0,time-length/speed)]) {
      if (length>speed*(time-delay)+eps) continue;
      let prev=a; const via=[];
      for (let n=1;n<=12;n++) {
        const t=time*n/12, p=mix(a,b,Math.max(0,(t-delay)/(time-delay || 1)));
        p[2]=a[2]+v*t-.5*g*t*t;
        if (!clear(prev,p)) break;
        if (n===12) return {time,via};
        via.push([p,t/time]); prev=p;
      }
    }
    return null;
  }
  function travel(from,to,longJump=false) {
    if ((++trialCount & 4095)===0) budget(trialCount<=3000000);
    const a=nodes[from], b=nodes[to], dz=b[2]-a[2], len=xy(a,b);
    if (dz>Math.max(54.5,len) || dz < -192) return;
    if (!longJump && Math.abs(dz)<=len+eps && clear(a,b)) {
      const m=mix(a,b,.5);
      if (floors(m[0],m[1]).some(z=>Math.abs(z-m[2])<=2)) {
        const kind=Math.abs(dz)<1?'ходьба':dz>0?'подъём':'спуск';
        link(from,to,kind,Math.max(.001,Math.hypot(len,dz)/speed+Math.max(0,dz)/600));
        return;
      }
    }
    if (!longJump && dz!==0 && dz<=18 && dz>=-192) {
      const corner=dz>0?[a[0],a[1],b[2]]:[b[0],b[1],a[2]];
      if (clear(a,corner) && clear(corner,b)) {
        const vertical=Math.abs(dz)<=18?Math.abs(dz)/180:Math.sqrt(-2*dz/800);
        const t=len/speed+vertical;
        link(from,to,dz>0?'ступень':'спуск',t,[[corner,(dz>0?vertical:len/speed)/t]]);
        return;
      }
    }
    const jump=arc(a,b);
    if (jump) link(from,to,'прыжок',jump.time,jump.via);
  }
  progress('Проверяем переходы между этажами…');
  for (let j=0;j<ny;j++) {
    budget(true);
    for (let i=0;i<nx;i++) {
      const here=columns[j*nx+i]; if (!here.length) continue;
      for (const [dx,dy] of [[1,0],[0,1],[1,1],[-1,1]]) {
        const x=i+dx, y=j+dy;
        if (x<0 || x>=nx || y>=ny) continue;
        const next=columns[y*nx+x];
        for (const a of here) for (const b of next) { travel(a,b); travel(b,a); }
        // Прыжок через разрыв шириной в одну клетку на той же отметке.
        const x2=x+dx,y2=y+dy;
        if (x2<0 || x2>=nx || y2>=ny) continue;
        for (const a of here) {
          if (next.some(b=>Math.abs(nodes[b][2]-nodes[a][2])<=54.5)) continue;
          for (const b of columns[y2*nx+x2]) if (Math.abs(nodes[b][2]-nodes[a][2])<=54.5) {
            travel(a,b,true); travel(b,a,true);
          }
        }
      }
    }
  }
  // Подъём только вдоль физической лестницы. С обоих концов тело должно
  // пройти к площадке, шахта проверяется на всём протяжении.
  for (const ladder of ladders) {
    const b=ladder.box, axis=b[3]-b[0]<b[4]-b[1]?0:1;
    for (const side of [-1,1]) {
      const p=[(b[0]+b[3])/2,(b[1]+b[4])/2,b[2]];
      p[axis]=(side<0?b[axis]:b[axis+3])+side*(radius+1);
      const low=floors(p[0],p[1]).find(z=>Math.abs(z-b[2])<=18);
      if (low===undefined) continue;
      p[2]=low;
      const neighbors=nearby(p,step*2), base=addNode(p);
      for (const id of neighbors) if (Math.abs(nodes[id][2]-low)<=18 && xy(p,nodes[id])<=step*1.5) {
        travel(id,base); travel(base,id);
      }
      for (const id of neighbors) {
        const q=nodes[id];
        if (Math.abs(q[2]-b[5])>18 || q[2]-low<=18) continue;
        const top=[p[0],p[1],q[2]];
        if (!clear(p,top) || !clear(top,q)) continue;
        const climb=(q[2]-low)/100, walk=xy(top,q)/speed, time=climb+walk;
        link(base,id,'лестница',time,[[top,climb/time]]);
        link(id,base,'лестница',time,[[top,walk/time]]);
      }
    }
  }
  const sources={};
  for (const team of ['T','CT']) {
    sources[team]=[];
    for (const pos of starts[team]) {
      const z=floors(pos[0],pos[1]).filter(h=>h<=pos[2]+1 && h>=pos[2]-80).sort((a,b)=>b-a)[0];
      if (z===undefined) continue;
      const p=[pos[0],pos[1],z];
      if (!clear(pos,p)) continue;
      const id=addNode(p);
      for (const to of nearby(p,step*1.5)) travel(id,to);
      if (links[id].length) sources[team].push(id);
    }
  }
  function inside(p,b) {
    return b.planes.every(q=>q[0]*p[0]+q[1]*p[1]+q[2]*p[2]<=q[3]+eps);
  }
  const targets={};
  for (const site of ['A','B']) {
    targets[site]=new Set();
    for (let i=0;i<nodes.length;i++) if ((sites[site]||[]).some(b=>inside(nodes[i],b))) targets[site].add(i);
  }
  // Дейкстра по направленным рёбрам. Штраф за близость только выбирает
  // альтернативу. В показания возвращается сумма исходных физических времён.
  function shortest(sources,goals,penalty) {
    if (!sources.length || !goals.size) return null;
    const dist=new Float64Array(nodes.length).fill(Infinity);
    const prev=new Int32Array(nodes.length).fill(-1), edge=new Array(nodes.length), heap=[];
    function push(id,cost) {
      let i=heap.length;
      while (i) {
        const parent=(i-1)>>1;
        if (heap[parent][1]<=cost) break;
        heap[i]=heap[parent]; i=parent;
      }
      heap[i]=[id,cost];
    }
    function pop() {
      const first=heap[0], last=heap.pop();
      if (heap.length) {
        let i=0;
        while (2*i+1<heap.length) {
          let child=2*i+1;
          if (child+1<heap.length && heap[child+1][1]<heap[child][1]) child++;
          if (heap[child][1]>=last[1]) break;
          heap[i]=heap[child]; i=child;
        }
        heap[i]=last;
      }
      return first;
    }
    for (const id of sources) { dist[id]=0; push(id,0); }
    while (heap.length) {
      const [id,cost]=pop();
      if (cost!==dist[id]) continue;
      if (goals.has(id)) {
        const ids=[id];
        while (prev[ids[ids.length-1]]>=0) ids.push(prev[ids[ids.length-1]]);
        ids.reverse();
        const points=[{p:nodes[ids[0]],t:0}], movement={};
        let time=0;
        for (const next of ids.slice(1)) {
          const e=edge[next];
          for (const [p,f] of e.via||[]) points.push({p,t:time+f*e.time});
          time+=e.time;
          points.push({p:nodes[next],t:time});
          movement[e.kind]=(movement[e.kind]||0)+e.time;
        }
        return {ids,points,time,movement};
      }
      for (const e of links[id]) {
        const d=cost + e.time*(1+penalty[e.to]);
        if (d>=dist[e.to]) continue;
        dist[e.to]=d; prev[e.to]=id; edge[e.to]=e; push(e.to,d);
      }
    }
    return null;
  }
  function search(team,site) {
    const found=[], penalty=new Float32Array(nodes.length), corridors=[];
    for (let attempt=0;attempt<6 && found.length<3;attempt++) {
      budget(true);
      const path=shortest(sources[team],targets[site],penalty);
      if (!path || (found.length && path.time>1.65*found[0].time+1)) break;
      const distinct=corridors.every(c=>{
        let far=0,total=0;
        for (let i=1;i<path.ids.length;i++) {
          const id=path.ids[i], len=xy(nodes[id],nodes[path.ids[i-1]]);
          total+=len; if (!c[id]) far+=len;
        }
        return far>=Math.max(3*step,.14*total);
      });
      const corridor=new Uint8Array(nodes.length), bump=new Float32Array(nodes.length);
      for (const id of path.ids) {
        const p=nodes[id];
        for (const n of nearby(p,144)) {
          const q=nodes[n], d=xy(p,q);
          if (Math.abs(q[2]-p[2])>40) continue;
          if (d<72) corridor[n]=1;
          bump[n]=Math.max(bump[n],1.4*(1-d/144));
        }
      }
      for (let i=0;i<penalty.length;i++) penalty[i]+=bump[i];
      if (distinct) { found.push(path); corridors.push(corridor); }
    }
    return found.sort((a,b)=>a.time-b.time);
  }
  progress('Сравниваем обходы к A и B…');
  const routes={T:[],CT:[]}, status={};
  for (const team of ['T','CT']) for (const site of ['A','B']) {
    const paths=search(team,site);
    status[team+site]=!sources[team].length?'Нет доступного спавна':
      !targets[site].size?'Нет доступной опоры в зоне':paths.length?'':'Путь на сетке не найден';
    for (const [i,path] of paths.entries()) {
      delete path.ids;
      routes[team].push({...path,site,name:team+' → '+site+' · '+(i+1)});
    }
  }
  function position(path,t) {
    const pts=path.points;
    if (t>=path.time) return pts[pts.length-1].p;
    let lo=0, hi=pts.length-1;
    while (hi-lo>1) { const mid=(lo+hi)>>1; if (pts[mid].t<=t) lo=mid; else hi=mid; }
    return mix(pts[lo].p,pts[hi].p,(t-pts[lo].t)/(pts[hi].t-pts[lo].t||1));
  }
  progress('Проверяем прямую видимость между вариантами…');
  const cases=[], spots=[];
  for (const [ti,tPath] of routes.T.entries()) for (const [ci,cPath] of routes.CT.entries()) {
    budget(true);
    const end=Math.max(tPath.time,cPath.time), scenario={ti,ci,hit:null};
    if (end>180) budget(false);
    for (let i=0;i<=Math.ceil(end/.15);i++) {
      const time=Math.min(i*.15,end), t=position(tPath,time), c=position(cPath,time);
      if (!visible(t,c)) continue;
      const hit={time,t,c};
      scenario.hit=hit;
      // Храним обе позиции. Соседние точки по разные стороны стены или
      // перекрытия не объединяются, даже если на плане они совпадают.
      let spot=spots.find(s=>[ ['t',t], ['c',c] ].every(([k,p])=>
        Math.abs(p[2]-s.hit[k][2])<36 && xy(p,s.hit[k])<=128 && visible(p,s.hit[k])));
      if (!spot) { spot={hit,ti,ci,count:0}; spots.push(spot); }
      spot.count++;
      break;
    }
    cases.push(scenario);
  }
  // Для плана показываем только поверхности, достижимые хотя бы от одного старта.
  const queue=[...sources.T,...sources.CT], seen=new Set(queue);
  for (let i=0;i<queue.length;i++) for (const e of links[queue[i]]) if (!seen.has(e.to)) {
    seen.add(e.to); queue.push(e.to);
  }
  const floor=new Float32Array(queue.length*3);
  queue.forEach((id,i)=>floor.set(nodes[id],3*i));
  return {bounds,step,floor,routes,status,cases,spots:spots.sort((a,b)=>b.count-a.count || a.hit.time-b.hit.time),
    totalNodes:nodes.length,elapsed:performance.now()-started};

}

/* Окно привязано к одному снимку карты. Повторное открытие перечитывает
   геометрию, в том числе после переката тел или изменения параметров экспорта. */
(function routePanel() {
  const el=id=>document.getElementById(id);
  const dialog=el('routeDialog'), status=el('routeStatus'), result=el('routeResult');
  let worker=null, workerUrl='', resultData=null, serial=0, watchdog, spotMarkers=[];
  const seconds=t=>t.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
  const coord=p=>p.map(Math.round).join(', ');
  const colors={T:'#ffa060',CT:'#70c8ff'};

  function stopWorker() {
    clearTimeout(watchdog);
    if (worker) worker.terminate();
    if (workerUrl) URL.revokeObjectURL(workerUrl);
    worker=null; workerUrl='';
  }
  dialog.addEventListener('close',()=>{ serial++; stopWorker(); resultData=null; });
  el('routeClose').onclick=()=>dialog.close();

  function options(select,items) {
    select.replaceChildren(...items.map(([value,label])=>new Option(label,value)));
  }
  function drawPlan(pair) {
    const d=resultData, cv=el('routePlan'), ctx=cv.getContext('2d');
    const [x0,y0,x1,y1]=d.bounds, size=cv.width, margin=18;
    const k=(size-2*margin)/Math.max(x1-x0,y1-y0);
    const sx=x=>(size-(x1-x0)*k)/2+(x-x0)*k, sy=y=>(size-(y1-y0)*k)/2+(y1-y)*k;
    const level=el('routeLevel').value;
    const show=z=>level==='all' || Math.floor(z/128)===Number(level);
    ctx.clearRect(0,0,size,size);
    const grid=d.step*k;
    for (let i=0;i<d.floor.length;i+=3) {
      const z=d.floor[i+2]; if (!show(z)) continue;
      const light=Math.max(22,Math.min(49,33+z/32));
      ctx.fillStyle='hsl(202 16% '+light+'%)';
      ctx.fillRect(sx(d.floor[i])-grid/2,sy(d.floor[i+1])-grid/2,grid+.4,grid+.4);
    }
    const selected={T:d.routes.T[+el('routeT').value],CT:d.routes.CT[+el('routeCT').value]};
    function line(path,team,primary) {
      ctx.strokeStyle=colors[team]; ctx.globalAlpha=primary?1:.56;
      ctx.lineWidth=primary?4:2; ctx.lineJoin='round'; ctx.setLineDash(primary?[]:[5,5]);
      ctx.beginPath();
      let previous=null;
      for (const {p} of path.points) {
        if (previous && show((p[2]+previous[2])/2)) {
          ctx.moveTo(sx(previous[0]),sy(previous[1])); ctx.lineTo(sx(p[0]),sy(p[1]));
        }
        previous=p;
      }
      ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha=1;
    }
    function marker(p,color,label,radius) {
      if (!show(p[2])) return;
      const x=sx(p[0]),y=sy(p[1]);
      ctx.fillStyle=color; ctx.strokeStyle='#09131d'; ctx.lineWidth=3;
      ctx.beginPath(); ctx.arc(x,y,radius,0,2*Math.PI); ctx.fill(); ctx.stroke();
      if (label) {
        ctx.font='bold 17px sans-serif'; ctx.strokeText(label,x+9,y-5);
        ctx.fillText(label,x+9,y-5);
      }
    }
    spotMarkers=[];
    if (el('routeAllSpots').checked) {
      ctx.font='bold 14px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
      for (const [i,spot] of d.spots.entries()) for (const key of ['t','c']) {
        const p=spot.hit[key]; if (!show(p[2])) continue;
        const x=sx(p[0]),y=sy(p[1]),r=8+Math.min(5,spot.count);
        spotMarkers.push({x,y,r,i});
        ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fillStyle='#192026'; ctx.fill();
        ctx.strokeStyle=key==='t'?colors.T:colors.CT; ctx.lineWidth=2; ctx.stroke();
        ctx.fillStyle='#ffe16b'; ctx.fillText(String(i+1),x,y);
      }
      ctx.textAlign='start'; ctx.textBaseline='alphabetic';
    }
    for (const team of ['T','CT']) {
      const path=selected[team]; if (!path) continue;
      for (const alt of d.routes[team]) if (alt.site===path.site && alt!==path) line(alt,team,false);
    }
    for (const team of ['T','CT']) {
      const path=selected[team]; if (!path) continue;
      line(path,team,true);
      marker(path.points[0].p,colors[team],team,5);
      marker(path.points[path.points.length-1].p,colors[team],path.site,5);
    }
    if (pair?.hit) {
      const {t,c}=pair.hit;
      if (show(t[2]) && show(c[2])) {
        ctx.strokeStyle='#ffe16b'; ctx.lineWidth=2; ctx.setLineDash([6,3]);
        ctx.beginPath(); ctx.moveTo(sx(t[0]),sy(t[1])); ctx.lineTo(sx(c[0]),sy(c[1])); ctx.stroke();
        ctx.setLineDash([]);
      }
      marker(t,'#ffe16b','T',7); marker(c,'#ffe16b','CT',7);
    }
  }

  function showPair() {
    const d=resultData; if (!d) return;
    const ti=Number(el('routeT').value), ci=Number(el('routeCT').value);
    const pair=d.cases.find(s=>s.ti===ti && s.ci===ci), hit=pair?.hit;
    el('routeHit').textContent=hit?
      'Первый обзор через '+seconds(hit.time)+' с. Координаты ног (X, Y, Z) · T ('+coord(hit.t)+'), CT ('+coord(hit.c)+').':
      pair?'До завершения пары на проверенных шагах времени контакта нет.':'Для сравнения нужны доступные пути обеих сторон.';
    el('routeMovement').textContent=['T','CT'].flatMap(team=>{
      const path=d.routes[team][team==='T'?ti:ci]; if (!path) return [];
      return [team+' · '+Object.entries(path.movement).map(([m,t])=>m+' '+seconds(t)+' с').join(', ')];
    }).join('. ');
    drawPlan(pair);
  }

  function render(d) {
    resultData=d;
    const rows=[];
    for (const site of ['A','B']) {
      const t=d.routes.T.find(r=>r.site===site), c=d.routes.CT.find(r=>r.site===site);
      const delta=t && c?t.time-c.time:null;
      const earlier=delta===null?'—':Math.abs(delta)<.005?'Вместе':(delta>0?'CT':'T')+' на '+seconds(Math.abs(delta))+' с';
      const tr=document.createElement('tr');
      for (const value of [site,t?seconds(t.time):d.status['T'+site],c?seconds(c.time):d.status['CT'+site],earlier]) {
        const td=document.createElement('td'); td.textContent=value; tr.append(td);
      }
      rows.push(tr);
    }
    el('routeTimes').replaceChildren(...rows);
    for (const team of ['T','CT']) {
      const select=el('route'+team), paths=d.routes[team];
      options(select,paths.length?paths.map((r,i)=>[i,r.name+' · '+seconds(r.time)+' с']):[[-1,'Нет маршрутов']]);
      select.disabled=!paths.length;
    }
    const levels=new Set();
    for (let i=2;i<d.floor.length;i+=3) levels.add(Math.floor(d.floor[i]/128));
    options(el('routeLevel'),[['all','Все отметки Z'],...Array.from(levels).sort((a,b)=>a-b).map(i=>[i,i*128+' … < '+(i+1)*128+' юн.'])]);
    options(el('routeSpot'),[['','Выбрать место'],...d.spots.map((s,i)=>[i,'№ '+(i+1)+' · пар: '+s.count+' · '+seconds(s.hit.time)+' с'])]);
    el('routeSpot').disabled=!d.spots.length;
    el('routeCounts').textContent='Проверено пар маршрутов: '+d.cases.length+'. С прямым обзором: '+d.cases.filter(s=>s.hit).length+
      '. Групп близких позиций: '+d.spots.length+'. Выбор места покажет одну из пар.';
    result.hidden=false;
    showPair();
  }
  for (const id of ['routeT','routeCT']) el(id).onchange=()=>{
    el('routeSpot').value=''; showPair();
  };
  el('routeLevel').onchange=showPair;
  el('routeAllSpots').onchange=showPair;
  el('routePlan').onclick=e=>{
    if (!resultData || !spotMarkers.length) return;
    const cv=e.currentTarget, box=cv.getBoundingClientRect();
    const x=(e.clientX-box.left)*cv.width/box.width, y=(e.clientY-box.top)*cv.height/box.height;
    let closest=null, best=Infinity;
    for (const mark of spotMarkers) {
      const d=Math.hypot(x-mark.x,y-mark.y);
      if (d<=mark.r+4 && d<best) {closest=mark; best=d;}
    }
    if (closest) {el('routeSpot').value=closest.i; el('routeSpot').onchange();}
  };
  el('routeSpot').onchange=()=>{
    const v=el('routeSpot').value;
    if (v==='') return;
    const spot=resultData.spots[Number(v)];
    el('routeT').value=spot.ti; el('routeCT').value=spot.ci; el('routeLevel').value='all'; showPair();
  };

  function open() {
    if (dialog.open) return;
    const token=++serial, map=cur;
    result.hidden=true; resultData=null;
    el('routeNumber').textContent=map?НОМЕР.код():'';
    status.textContent=map?'Готовим геометрию открытой карты…':'Сначала откройте или сгенерируйте карту.';
    dialog.showModal();
    if (!map) return;
    // Два кадра дают браузеру вывести окно до синхронного экспорта VMF.
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if (token!==serial || !dialog.open) return;
      const start=performance.now();
      try {
        if (cur!==map) throw Error('Карта сменилась. Откройте расчёт снова.');
        const scene=ПРОГУЛКА.сценаКарты();
        const data=routeGeometry(scene,[0,0,W*CELL,H*CELL],ПРОГУЛКА);
        const script='const analyze='+physicalRoutes.toString()+';onmessage=e=>{try{const d=analyze(e.data,msg=>postMessage({msg}));postMessage({d},[d.floor.buffer]);}catch(err){postMessage({error:err.message});}}';
        workerUrl=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));
        worker=new Worker(workerUrl);
        function fail(message) { stopWorker(); status.textContent=message; }
        worker.onerror=e=>fail('Ошибка анализа: '+e.message);
        worker.onmessage=({data})=>{
          if (token!==serial) return;
          if (data.msg) { status.textContent=data.msg; return; }
          if (data.error) { fail(data.error); return; }
          stopWorker(); render(data.d);
          status.textContent='Доступных позиций от спавнов: '+(data.d.floor.length/3).toLocaleString('ru-RU')+
            ' · шаг 32 юн. · расчёт со сценой '+seconds((performance.now()-start)/1000)+' с';
        };
        watchdog=setTimeout(()=>fail('Исчерпан бюджет анализа. Расчёт остановлен.'),30000);
        worker.postMessage(data);
      } catch (e) { stopWorker(); status.textContent='Расчёт прерван. '+e.message; }
    }));
  }
  el('routeOpen').onclick=open;
  el('routeBalance').onclick=open;
})();
