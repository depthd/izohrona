/* Освещение статических брашей в координатах Source (Z вверх). Один атлас
   на прогулку. Замена текстуры в библиотеке меняет только альбедо. */
const ОСВЕЩЕНИЕ = (() => {
  const число = (x, запас) => x != null && x !== '' && Number.isFinite(+x) ? +x : запас;
  const сила = (x, запас) => Math.max(0, число(x, запас));
  const clamp = x => Math.max(0, Math.min(1, x));
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  function цвет(value, запас){
    const rgb = String(value || '').trim().split(/\s+/).map(Number);
    return (rgb.length === 3 && rgb.every(Number.isFinite) ? rgb : запас).map(x => clamp(x/255));
  }
  function источники(ents){
    const env = ents.find(e => e.cls === 'light_environment' && число(e.props.enabled,1))
             || ents.find(e => e.cls === 'light_environment');
    const p = env ? env.props : {}, a = env ? env.angles : [];
    const pitch = число(a[0],50)*Math.PI/180, yaw = число(a[1],220)*Math.PI/180;
    const направление = [-Math.cos(pitch)*Math.cos(yaw), -Math.cos(pitch)*Math.sin(yaw), Math.sin(pitch)];
    const scale = сила(p.brightnessscale,1) * (число(p.enabled,1) ? 1 : 0);
    const солнце = цвет(p.color,[255,255,240]).map(c => c*c*сила(p.brightness,300/255)*scale);
    const небо = цвет(p.skycolor,[180,190,210]).map(c => c*c*сила(p.skyintensity,60/255)*scale);
    const лампы = [];
    for(const e of ents){
      if(e.cls !== 'light_omni2' || !e.at.every(Number.isFinite)) continue;
      const q = e.props;
      if(!число(q.enabled,1) || !число(q.directlight,1)) continue;
      // vmfToScene отбрасывает исходные люмены, а toVmap клонирует
      // light_omni2 из data/obrazec.vmap.txt (1000 lm, brightness_units=0).
      const мощность = сила(q.brightness_lumens,1000)/1000 * сила(q.brightnessscale,1);
      const range = сила(q.range,4600);
      if(мощность && range) лампы.push({p:e.at, цвет:цвет(q.color,[255,246,228]).map(c => c*c*мощность),
        range, falloff:Math.max(0.25,сила(q.falloff,1))});
    }
    return {направление, солнце, небо, лампы, тени:число(p.castshadows,1), прямой:число(p.directlight,1),
      отскок:сила(p.bouncescale,1)};
  }

  // Дерево объёмов для лучей. Коробки проверяем по габариту, скошенные
  // браши и клинья дополнительно по плоскостям. Небо и клипы пропускают свет.
  function дерево(браши){
    if(!браши.length) return null;
    if(браши.length === 1){
      const br = браши[0];
      const коробка = br.пл.every(q => q.slice(0,3).some(k => Math.abs(k) > 0.99999999));
      return {b:br.b, пл:коробка ? null : br.пл};
    }
    const b = [Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
    for(const br of браши) for(let i=0;i<3;i++){
      b[i]=Math.min(b[i],br.b[i]); b[i+3]=Math.max(b[i+3],br.b[i+3]);
    }
    let axis=0;
    for(let i=1;i<3;i++) if(b[i+3]-b[i] > b[axis+3]-b[axis]) axis=i;
    браши.sort((a,c) => (a.b[axis]+a.b[axis+3])-(c.b[axis]+c.b[axis+3]));
    const mid=браши.length>>1;
    return {b, left:дерево(браши.slice(0,mid)), right:дерево(браши.slice(mid))};
  }
  function луч(d){ return {d, inv:d.map(k => Math.abs(k)>1e-12 ? 1/k : 0)}; }
  function закрыт(node,p,r,длина){
    if(!node) return false;
    const b=node.b, inv=r.inv;
    let lo=0, hi=длина;
    for(let i=0;i<3;i++){
      if(!inv[i]){ if(p[i]<b[i] || p[i]>b[i+3]) return false; continue; }
      const a=(b[i]-p[i])*inv[i], c=(b[i+3]-p[i])*inv[i];
      lo=Math.max(lo,Math.min(a,c)); hi=Math.min(hi,Math.max(a,c));
      if(hi<=lo) return false;
    }
    if(node.left) return закрыт(node.left,p,r,длина) || закрыт(node.right,p,r,длина);
    if(node.пл) for(const q of node.пл){
      const dir=dot(q,r.d), dist=q[3]-dot(q,p);
      if(Math.abs(dir)<1e-10){ if(dist<0) return false; }
      else if(dir<0) lo=Math.max(lo,dist/dir);
      else hi=Math.min(hi,dist/dir);
      if(hi<=lo) return false;
    }
    return true;
  }
  const небосвод = [[0,0,1],[0.8,0,0.6],[-0.8,0,0.6],[0,0.8,0.6],[0,-0.8,0.6]].map(луч);
  function освещённость(мир,свет){
    const root=дерево(мир.браши.filter(b => !b.инстр));
    const sun=луч(свет.направление);
    return (p,n,ближние) => {
      let sky=0;
      for(const r of небосвод){
        const w=Math.max(0,dot(n,r.d));
        if(w && !закрыт(root,p,r,1100)) sky+=w/3.4;
      }
      let direct=свет.прямой ? Math.max(0,dot(n,sun.d)) : 0;
      if(direct && свет.тени && закрыт(root,p,sun,1e6)) direct=0;
      let bounce=(0.045+0.12*sky)*свет.отскок;
      if(Math.abs(n[2])<0.7 && закрыт(root,p,луч([n[0]*0.55,n[1]*0.55,-1]),32)) bounce*=0.58;
      const rgb=свет.небо.map((c,i) => 0.016 + c*(0.25+1.6*sky) + свет.солнце[i]*(0.91*direct+bounce));
      for(const l of ближние){
        const dx=l.p[0]-p[0], dy=l.p[1]-p[1], dz=l.p[2]-p[2], d2=dx*dx+dy*dy+dz*dz;
        const limit=Math.min(800,l.range);
        if(d2>=limit*limit || d2<0.0001) continue;
        const d=Math.sqrt(d2), dir=[dx/d,dy/d,dz/d], cos=dot(n,dir);
        if(cos<=0 || закрыт(root,p,луч(dir),d-0.1)) continue;
        const fade=1-d2/(limit*limit);
        const k=0.62*cos*fade*fade / (1 + Math.pow(d/125,1+l.falloff));
        for(let i=0;i<3;i++) rgb[i]+=l.цвет[i]*k;
      }
      // В r128 у прогулки исходные превью и вывод в display RGB. Переводим
      // только линейный свет в множитель для этих текстур, до выборки альбедо.
      return rgb.map(c => Math.min(1.35,Math.sqrt(c)));
    };
  }

  // UV2 отдельны от развёртки материалов. Края грани лежат в центрах крайних
  // текселей, поэтому линейная фильтрация не смешивает две грани в атласе.
  function участок(g,шаг){
    let z=0;
    for(let i=1;i<3;i++) if(Math.abs(g.n[i])>Math.abs(g.n[z])) z=i;
    const u=(z+1)%3, v=(z+2)%3;
    const us=g.v.map(p => p[u]), vs=g.v.map(p => p[v]);
    let u0=Math.min(...us), v0=Math.min(...vs);
    const u1=Math.max(...us),v1=Math.max(...vs);
    // Пол разбит на узкие параллельные браши. Одна мировая решётка
    // даёт одинаковую билинейную интерполяцию с обеих сторон каждого стыка.
    if(g.n[2]>0.99999999){
      const cell=шаг/2, phase=cell*0.37;
      u0=Math.floor((u0-phase)/cell)*cell+phase; v0=Math.floor((v0-phase)/cell)*cell+phase;
      const w=1+Math.ceil((u1-u0)/cell), h=1+Math.ceil((v1-v0)/cell);
      return {u,v,z,u0,v0,du:(w-1)*cell,dv:(h-1)*cell,w,h,cell};
    }
    const du=u1-u0,dv=v1-v0;
    const размер = d => d<шаг*0.45 ? 1 : Math.min(96,1+Math.ceil(d/шаг));
    return {u,v,z,u0,v0,du,dv,w:размер(du),h:размер(dv)};
  }
  function атлас(грани,мир,свет,maxTexture){
    const width=Math.min(1024,maxTexture), shade=освещённость(мир,свет);
    const лимит=Math.min(2048,maxTexture);
    let layouts, height;
    for(let шаг=48;;шаг*=2){
      layouts=грани.map(g => ({g,a:участок(g,шаг)})).sort((l,r) => r.a.h-l.a.h);
      let x=0,y=0,row=0;
      for(const {a} of layouts){
        if(x+a.w>width){ y+=row; row=0; x=0; }
        a.x=x; a.y=y; x+=a.w; row=Math.max(row,a.h);
      }
      height=Math.max(1,y+row);
      if(height<=лимит && layouts.every(l => l.a.w<=width)) break;
      // Минимум общих узлов для горизонтальной грани — четыре.
      if(шаг>32768){ throw new Error('Слишком много граней для атласа освещения'); }
      if(грани.length>width*maxTexture) throw new Error('Слишком много граней для атласа освещения');
    }
    const bytes=new Uint8Array(width*height*4), полы=new Map();
    for(const {g,a} of layouts){
      g.свет=a;
      const n=g.n;
      const radius=Math.max(...g.v.map(p => Math.hypot(p[0]-g.ц[0],p[1]-g.ц[1],p[2]-g.ц[2])));
      const ближние=свет.лампы.filter(l => Math.hypot(l.p[0]-g.ц[0],l.p[1]-g.ц[1],l.p[2]-g.ц[2])<=radius+(a.cell || 0)*2+Math.min(800,l.range));
      let cache;
      if(a.cell){
        const z=g.ц[2];
        if(!полы.has(z)) полы.set(z,new Map());
        cache=полы.get(z);
      }
      for(let j=0;j<a.h;j++) for(let i=0;i<a.w;i++){
        const p=[0,0,0];
        p[a.u]=a.u0+a.du*(a.w===1 ? 0.5 : i/(a.w-1));
        p[a.v]=a.v0+a.dv*(a.h===1 ? 0.5 : j/(a.h-1));
        p[a.z]=(g.d-dot(n,p))/n[a.z];
        // На границе берём пробу немного внутри грани: соседний пол/стена
        // может иметь общую вершину. Внешние углы наклонных полигонов
        // прижимаем к их контуру, чтобы за краем не подсвечивало сквозь стену.
        let fraction=1;
        if(!a.cell && !g.пр) for(let k=0;k<g.v.length;k++){
          const b=g.v[k], c=g.v[(k+1)%g.v.length], eu=c[a.u]-b[a.u], ev=c[a.v]-b[a.v];
          const side=(eu*(p[a.v]-b[a.v])-ev*(p[a.u]-b[a.u]))*n[a.z];
          if(side>=0) continue;
          const mid=(eu*(g.ц[a.v]-b[a.v])-ev*(g.ц[a.u]-b[a.u]))*n[a.z];
          fraction=Math.min(fraction,mid/(mid-side));
        }
        if(!a.cell){
          const dist=Math.hypot(p[0]-g.ц[0],p[1]-g.ц[1],p[2]-g.ц[2]);
          fraction=Math.max(0,fraction-0.8/(dist || 1));
          for(let t=0;t<3;t++) p[t]=g.ц[t]+(p[t]-g.ц[t])*fraction;
        }
        for(let t=0;t<3;t++) p[t]+=n[t]*0.8;
        const key=cache && (Math.round(p[0]/a.cell)+','+Math.round(p[1]/a.cell));
        let rgb=cache && cache.get(key);
        if(!rgb){ rgb=shade(p,n,ближние); if(cache) cache.set(key,rgb); }
        const offset=((a.y+j)*width+a.x+i)*4;
        for(let t=0;t<3;t++) bytes[offset+t]=Math.round(rgb[t]*255/1.35);
        bytes[offset+3]=255;
      }
    }
    const texture=new THREE.DataTexture(bytes,width,height,THREE.RGBAFormat);
    texture.minFilter=texture.magFilter=THREE.LinearFilter;
    texture.generateMipmaps=false; texture.needsUpdate=true;
    return texture;
  }
  function uv(a,p,tex){
    return [(a.x+0.5+(a.w-1)*(p[a.u]-a.u0)/(a.du || 1))/tex.image.width,
            (a.y+0.5+(a.h-1)*(p[a.v]-a.v0)/(a.dv || 1))/tex.image.height];
  }
  return {источники, атлас, uv};
})();
