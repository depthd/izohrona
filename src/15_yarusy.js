/* A street entrance consumes an actual flat apron in the old plan. Behind it
   the building occupies unused masonry. Local u follows the facade, v goes
   into the building. Dimensions below are in 16u detail cells. */
const YARUSY = (() => {
  const S = 16, tower = 9;
  const basis = [[1,0,0,1], [0,1,-1,0], [-1,0,0,-1], [0,-1,1,0]];
  function gridPoint(p,u,v) {
    const [a,b,c,d] = basis[p.dir];
    return [p.x+a*u+c*v, p.y+b*u+d*v];
  }
  function world(p,u,v,z) {
    const [x,y] = gridPoint(p,u,v);
    return [x*S,(p.H-y)*S,p.z+z];
  }
  function rect(p,u,v,U,V) {
    const [x,y] = gridPoint(p,u,v), [X,Y] = gridPoint(p,U,V);
    return [Math.min(x,X),Math.min(y,Y),Math.max(x,X),Math.max(y,Y)];
  }
  function plan(f) {
    if (!THRU || f.CELL !== S) return;
    const {W,H,g,zfield} = f, blocked = new Uint8Array(g.length);
    function mark(x,y,X,Y) {
      for(let j=Math.max(0,y);j<Math.min(H,Y);j++)
        blocked.fill(1,j*W+Math.max(0,Math.min(W,x)),j*W+Math.max(0,Math.min(W,X)));
    }
    for (const q of [...f.cover,...f.lmarks]) mark(q.x-1,q.y-1,q.x+(q.w||1)+1,q.y+(q.h||1)+1);
    for (const q of f.plan.builds) mark(q.x0-1,q.y0-1,q.x1+1,q.y1+1);
    for (const q of f.palaces) mark(q.x0-1,q.y0-1,q.x1+2,q.y1+2);
    for (const q of f.plan.doors) mark(q.x-3,q.y-3,q.x+(q.w||1)+3,q.y+(q.w||1)+3);
    for (const k of ['A','B','T','CT']) {
      const q = f.px[k];
      mark(q.x-10,q.y-10,q.x+11,q.y+11);
    }
    // Summed footprint: reject existing rooms, protected brushes and the sky boundary.
    const stride=W+1, occupied=new Uint32Array(stride*(H+1));
    for(let y=0;y<H;y++) {
      let n=0;
      for(let x=0;x<W;x++) {
        const i=y*W+x;
        if(f.rampMask?.[i] || f.stairMask?.[i] || f.plan.tun[i]) blocked[i]=1;
        n+=Boolean(g[i] || blocked[i]);
        occupied[(y+1)*stride+x+1]=occupied[y*stride+x+1]+n;
      }
    }
    function vacant([x,y,X,Y]) {
      return x>=3 && y>=3 && X<=W-3 && Y<=H-3 &&
        occupied[Y*stride+X]-occupied[y*stride+X]-occupied[Y*stride+x]+occupied[y*stride+x]===0;
    }
    const height=i=>Math.round(zfield[i]*72/8)*8;
    // Both the six-cell mouth and several player lengths in front must already be floor.
    function apron(p,r) {
      const [x,y,X,Y]=rect(p,...r);
      if(x<2 || y<2 || X>W-2 || Y>H-2) return null;
      const z=height(y*W+x);
      for(let j=y;j<Y;j++) for(let i=x;i<X;i++) {
        const k=j*W+i;
        if(!g[k] || blocked[k] || height(k)!==z) return null;
      }
      return z;
    }
    const rng=mulberry32((f.seed^0x630b91d3)>>>0);
    let best=null, bestScore=-Infinity;
    for(let dir=0;dir<4;dir++) for(let y=3;y<H-3;y++) for(let x=3;x<W-3;x++) {
      const p={x,y,dir,H}, [fx,fy]=gridPoint(p,4.5,-0.5), [ix,iy]=gridPoint(p,4.5,0.5);
      if(!g[Math.floor(fy)*W+Math.floor(fx)] || g[Math.floor(iy)*W+Math.floor(ix)]) continue;
      const z=apron(p,[1,-5,8,0]);
      if(z===null) continue;
      for(const len of [26,32,40,48]) for(const rises of [8,9]) {
        const depth=6+2*rises+5;
        const footprint=rect(p,0,0,len,depth);
        if(!vacant(footprint)) continue;
        for(const sideExit of [true,false]) {
          // Opposite street / corner exit if available, otherwise two doors on a frontage.
          const right=sideExit?[len,1,len+5,7]:[len-8,-5,len-1,0];
          const z2=apron(p,right);
          if(z2===null || Math.abs(z2-z)>16) continue;
          let exposure=0;
          for(let u=tower;u<len-tower;u++) {
            const [sx,sy]=gridPoint(p,u+0.5,-0.5);
            exposure+=!!g[Math.floor(sy)*W+Math.floor(sx)];
          }
          const score=rng()*18+exposure*0.6+(sideExit?12:0)+len*0.18;
          if(score>bestScore) {bestScore=score; best={...p,z,len,depth,rises,sideExit,z2};}
        }
      }
    }
    if(!best) return;
    const p=f.yarusy=best, [x,y,X,Y]=rect(p,0,0,p.len,p.depth);
    for(let j=y;j<Y;j++) {
      g.fill(1,j*W+x,j*W+X);
      zfield.fill(p.z/72,j*W+x,j*W+X);
    }
    p.paths=paths(p);
  }

  // Anchors are foot positions in VMF coordinates. No invisible link is exported.
  function paths(p) {
    const L=p.len,D=p.depth,h=p.rises*S, r=L-4.5, P=(u,v,z=0)=>world(p,u,v,z);
    const streetA=P(4.5,-4), streetB=p.sideExit?P(L+4,4,p.z2-p.z):P(r,-4,p.z2-p.z);
    const start=[streetA,P(4.5,4)], finish=[P(r,4),streetB];
    const mid=P(L/2,4);
    const leftBay=(tower+L/2)/2, rightBay=(L/2+1+L-tower)/2;
    return {
      lower:[...start,mid,...finish],
      upper:[...start,P(4.5,D-3,h),P(leftBay,D-3,h),P(leftBay,4,h),
             P(L/2,4,h),P(rightBay,4,h),P(rightBay,D-3,h),P(r,D-3,h),...finish],
      overlap:[mid,P(L/2,4,h)]
    };
  }
  function emit(p,put) {
    if(!p) return;
    const L=p.len,D=p.depth,high=p.rises*S,top=high+144;
    function box(u,v,z,U,V,Z,mat) {
      const a=world(p,u,v,z), b=world(p,U,V,Z);
      put(Math.min(a[0],b[0]),Math.min(a[1],b[1]),a[2],
          Math.max(a[0],b[0]),Math.max(a[1],b[1]),b[2],mat);
    }
    box(0,0,top,L,D,top+16,'floor');
    box(tower,1,high-16,L-tower,D-1,high,'floor');
    // The rear half of each apartment rests on masonry. Its front edge
    // is the back wall of the covered public passage below the windows.
    box(tower,9,0,L-tower,D-1,high-16,'wall');
    // The frontage includes a pair of tall stair windows and a band of gallery windows.
    box(0,0,0,1,1,top,'wall');
    box(1,0,104,8,1,high+40,'wall');
    box(0,0,top-32,L,1,top,'wall');
    box(8,0,0,L-8,1,high+56,'wall');
    for(let u=8;u<L-8;u+=7) box(u,0,high+56,u+1,1,top-32,'wall');
    if(p.sideExit) box(L-8,0,0,L-1,1,high+40,'wall');
    else box(L-8,0,104,L-1,1,high+40,'wall');
    box(L-1,0,0,L,1,top,'wall');
    box(0,D-1,0,L,D,top,'wall');
    box(0,1,0,1,D-1,top,'wall');
    if(p.sideExit) {
      box(L-1,1,104,L,7,top,'wall');
      box(L-1,7,0,L,D-1,top,'wall');
    } else box(L-1,1,0,L,D-1,top,'wall');
    // Each tower has a low door at the foot and a second door on the upper landing.
    for(const [a,b,j] of [[1,tower,tower-1],[L-tower,L-1,L-tower]]) {
      box(j,1,104,j+1,7,top,'wall');
      box(j,7,0,j+1,D-6,top,'wall');
      box(j,D-6,0,j+1,D-1,high,'wall');
      box(j,D-6,high+112,j+1,D-1,top,'wall');
      const lo=a===1?a:a+1, hi=a===1?b-1:b;
      for(let n=0;n<p.rises;n++) box(lo,6+2*n,0,hi,8+2*n,(n+1)*S,'step');
      box(lo,D-5,0,hi,D-1,high,'floor');
    }
    // Transverse partition makes the two upper bays turn towards the lit frontage.
    if(L>=32) {
      box(L/2,1,high+112,L/2+1,8,top,'wall');
      box(L/2,8,high,L/2+1,D-1,top,'wall');
    }
  }
  return {plan,emit};
})();
