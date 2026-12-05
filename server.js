// imoveryou.io server (alpha): floors = rooms, server-side bots, bow draw-back, curve shots, walls, points + skins.
// Run: npm install && npm start.  Test panel: open the game with ?dev=YOUR_KEY (set DEV_KEY env var on Render).
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {WebSocketServer}=require('ws');
const A=2400,TICK=30,DT=1/TICK,PORT=process.env.PORT||3000,DEV_KEY=process.env.DEV_KEY||'devtest';
// Per-player test settings (changed from the test panel, affect only that player).
const DEF={speed:290,maxCharge:.4,minSpd:400,maxSpd:1400,rec:.25,arrowLife:.9,arrowDmg:34,bounceK:1,dashCd:1.6,dashSpd:1500,dashTime:.14,curveWin:1,curveK:1,need:3,lives:5,healTime:3,healDelay:1.5,god:false,selfHit:true,healOn:true,startAmmo:10,quiverCap:0,infAmmo:false};
const LIM={speed:[100,900],maxCharge:[.1,5],minSpd:[100,2000],maxSpd:[200,3000],rec:[0,2],arrowLife:[.2,3],arrowDmg:[1,200],bounceK:[0,1.2],dashCd:[0,5],dashSpd:[300,4000],dashTime:[.05,.6],curveWin:[0,3],curveK:[0,3],need:[1,20],lives:[1,20],healTime:[.5,30],healDelay:[0,5],startAmmo:[0,500],quiverCap:[0,1000]};
// Bot difficulty (server-wide). aimErr = aim error in radians, reload = seconds between shots, dmg = damage multiplier.
const PRESETS={easy:{aimErr:.8,speed:90,reload:1.8,sight:450,dash:.1,dmg:.5,floorScale:.3},normal:{aimErr:.6,speed:115,reload:1.1,sight:550,dash:.3,dmg:.75,floorScale:.5},hard:{aimErr:.34,speed:150,reload:.4,sight:650,dash:.6,dmg:1,floorScale:1}};
const BLIM={aimErr:[0,1.5],speed:[40,300],reload:[.25,4],sight:[200,900],dash:[0,1],dmg:[.1,1.5],floorScale:[0,2]};
const BD={...PRESETS.normal};
// Arrows (the quiver) are both your ammo and your score. These settings are server-wide and can be changed from the test panel.
const ECONDEF={spawnRate:1.5,maxPick:60,pickVal:1,dropPct:1,dropLife:60,botDrop:5,   // floor arrows: spawn per second per floor, max on the floor, arrows each, share of a quiver dropped on death, seconds a drop lasts, arrows a bot drops
  kill:6,botKill:2,quiverDiv:5,bonusCap:20,bounty1:25,bounty2:15,bounty3:10,         // points: per kill, per bot kill, +1 per this many arrows the victim carried (capped), bounty for killing the #1/#2/#3 player
  floorPts:10,floorStep:5,floorMult:.15,topMult:2,multCap:4,survive:1,surviveEvery:20,topMin:4};   // points: climbing a floor, +per floor reached, earnings bonus per floor, multiplier while you are top 3, cap, trickle for surviving, players needed online for top-3 rules
const ELIM={spawnRate:[0,20],maxPick:[0,300],pickVal:[1,20],dropPct:[0,1],dropLife:[5,600],botDrop:[0,50],kill:[0,100],botKill:[0,50],quiverDiv:[1,50],bonusCap:[0,200],bounty1:[0,200],bounty2:[0,200],bounty3:[0,200],floorPts:[0,200],floorStep:[0,50],floorMult:[0,2],topMult:[1,5],multCap:[1,10],survive:[0,20],surviveEvery:[5,300],topMin:[1,50]};
const ECON={...ECONDEF};
// ---- static files ----
const PUB=path.join(__dirname,'public'),MIME={'.html':'text/html; charset=utf-8','.json':'application/json','.js':'text/javascript','.webmanifest':'application/manifest+json','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav'};
const srv=http.createServer((q,r)=>{
  let u;try{u=decodeURIComponent((q.url||'/').split('?')[0])}catch{r.writeHead(400);return r.end()}
  if(u==='/')u='/index.html';
  const f=path.normalize(path.join(PUB,u));
  if(!f.startsWith(PUB+path.sep)||!MIME[path.extname(f)]){r.writeHead(404);return r.end()}
  fs.readFile(f,(e,d)=>{r.writeHead(e?404:200,{'Content-Type':MIME[path.extname(f)],'Cache-Control':'no-cache'});r.end(e?undefined:d)});
});
const wss=new WebSocketServer({server:srv});
// ---- skins ----
let SK=new Map([['classic',{price:0}]]);
try{for(const s of JSON.parse(fs.readFileSync(path.join(PUB,'skins.json'))).skins)SK.set(String(s.id),{price:Math.max(0,+s.price||0)})}catch{}
// ---- storage: Postgres when DATABASE_URL is set (accounts survive restarts); otherwise a JSON file for local testing only ----
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const DEFPROF=()=>({points:0,owned:['classic'],skin:'classic'});
let store;
if(process.env.DATABASE_URL){
  const {Pool}=require('pg');
  const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='off'?false:{rejectUnauthorized:false},max:5});
  store={
    async init(){await pool.query(`create table if not exists accounts(id serial primary key,email text unique not null,name text not null,hash text not null,created timestamptz default now());
      create table if not exists sessions(hash text primary key,account_id int not null references accounts(id) on delete cascade,created timestamptz default now());
      create table if not exists profiles(owner text primary key,points int not null default 0,owned jsonb not null default '["classic"]',skin text not null default 'classic',updated timestamptz default now())`)},
    async account(email){return (await pool.query('select id,email,name,hash from accounts where email=$1',[email])).rows[0]||null},
    async createAccount(email,name,hash){return (await pool.query('insert into accounts(email,name,hash) values($1,$2,$3) returning id',[email,name,hash])).rows[0].id},   // duplicate email throws code 23505
    async session(tok){return (await pool.query("select a.id,a.email,a.name from sessions s join accounts a on a.id=s.account_id where s.hash=$1 and s.created>now()-interval '90 days'",[sha(tok)])).rows[0]||null},
    async newSession(id,tok){await pool.query('insert into sessions(hash,account_id) values($1,$2)',[sha(tok),id])},
    async delSession(tok){await pool.query('delete from sessions where hash=$1',[sha(tok)])},
    async deleteAccount(id){await pool.query('delete from profiles where owner=$1',['a:'+id]);await pool.query('delete from accounts where id=$1',[id])},
    async loadProfile(o){const r=(await pool.query('select points,owned,skin from profiles where owner=$1',[o])).rows[0];return r?{points:r.points,owned:r.owned,skin:r.skin}:null},
    async saveProfiles(l){for(const [o,p] of l)await pool.query('insert into profiles(owner,points,owned,skin) values($1,$2,$3,$4) on conflict(owner) do update set points=$2,owned=$3,skin=$4,updated=now()',[o,p.points,JSON.stringify(p.owned),p.skin])},
  };
}else{
  const F=path.join(process.env.DATA_DIR||__dirname,'data.json');let D={accounts:[],sessions:{},profiles:{}};
  try{const raw=JSON.parse(fs.readFileSync(F));if(raw.accounts)D={...D,...raw};else for(const k in raw)D.profiles['g:'+k]=raw[k]}catch{}
  const flush=()=>{try{fs.writeFileSync(F,JSON.stringify(D))}catch{}};
  store={
    async init(){console.log('No DATABASE_URL set: using data.json (on Render free this resets on redeploy)')},
    async account(e){return D.accounts.find(a=>a.email===e)||null},
    async createAccount(e,n,h){if(D.accounts.some(a=>a.email===e)){const x=new Error('dup');x.code='23505';throw x}const id=D.accounts.reduce((m,a)=>Math.max(m,a.id),0)+1;D.accounts.push({id,email:e,name:n,hash:h});flush();return id},
    async session(t){const id=D.sessions[sha(t)],a=id&&D.accounts.find(a=>a.id===id);return a?{id:a.id,email:a.email,name:a.name}:null},
    async newSession(id,t){D.sessions[sha(t)]=id;flush()},
    async delSession(t){delete D.sessions[sha(t)];flush()},
    async deleteAccount(id){D.accounts=D.accounts.filter(a=>a.id!==id);for(const k in D.sessions)if(D.sessions[k]===id)delete D.sessions[k];delete D.profiles['a:'+id];flush()},
    async loadProfile(o){return D.profiles[o]?JSON.parse(JSON.stringify(D.profiles[o])):null},
    async saveProfiles(l){for(const [o,p] of l)D.profiles[o]=JSON.parse(JSON.stringify(p));flush()},
  };
}
// Profiles are cached in memory while a player is connected and written back every 10 s (and on leave / shutdown).
const cache=new Map(),dirtyP=new Set();
async function getProfile(o){let p=cache.get(o);if(!p){p=(await store.loadProfile(o))||DEFPROF();cache.set(o,p)}return p}
async function flushProfiles(){if(!dirtyP.size)return;const l=[...dirtyP].filter(o=>cache.has(o)).map(o=>[o,cache.get(o)]);dirtyP.clear();try{await store.saveProfiles(l)}catch(e){console.error('save failed:',e.message);for(const [o] of l)dirtyP.add(o)}}
setInterval(flushProfiles,10000);process.on('SIGTERM',async()=>{await flushProfiles();process.exit(0)});
async function release(o,ws){if(!o||[...(wss.clients||[])].some(c=>c!==ws&&c.p&&c.p.owner===o))return;await flushProfiles();cache.delete(o)}
const prof=p=>cache.get(p.owner);
const give=(p,n)=>{if(!p.bot&&p.owner&&cache.has(p.owner)){prof(p).points+=n;dirtyP.add(p.owner)}};
const sendProf=p=>{const x=prof(p);p.ws.send(JSON.stringify({t:'prof',points:x.points,owned:x.owned,skin:x.skin,dev:p.dev,acct:p.acct?{name:p.acct.name,email:p.acct.email}:null}))};
// ---- passwords (scrypt) + login rate limit ----
const scrypt=(pw,salt)=>new Promise((res,rej)=>crypto.scrypt(pw,salt,64,(e,k)=>e?rej(e):res(k)));
const hashPw=async pw=>{const s=crypto.randomBytes(16);return s.toString('hex')+'$'+(await scrypt(pw,s)).toString('hex')};
const checkPw=async(pw,h)=>{const [s,k]=String(h).split('$'),d=await scrypt(pw,Buffer.from(s,'hex')),e=Buffer.from(k,'hex');return d.length===e.length&&crypto.timingSafeEqual(d,e)};
const RL=new Map();
const limited=(ip,max=20,win=600000)=>{const n=Date.now();let r=RL.get(ip);if(!r||n-r.t>win){r={t:n,c:0};RL.set(ip,r)}return ++r.c>max};
setInterval(()=>{const n=Date.now();for(const [k,r] of RL)if(n-r.t>600000)RL.delete(k)},60000);
// ---- game ----
const rooms=new Map();let nid=1,lb=[],lbT=0;
const R=(a,b)=>a+Math.random()*(b-a);
const num=(v,d=0,max=1e4)=>Number.isFinite(+v)?Math.max(-max,Math.min(max,+v)):d;
const cl=(v,[lo,hi],d)=>Math.max(lo,Math.min(hi,num(v,d,1e6)));
function wallsFor(f){   // none on floor 1; pinwheel of bars from floor 2; corner pillars from floor 3
  if(f<2)return[];
  const w=[{x:1000,y:1000,w:300,h:40},{x:1360,y:1000,w:40,h:300},{x:1100,y:1360,w:300,h:40},{x:1000,y:1100,w:40,h:300}];
  if(f>=3)for(const [x,y] of [[560,560],[1760,560],[560,1760],[1760,1760]])w.push({x,y,w:80,h:80});
  return w;
}
const hitWall=(w,x,y,m=2)=>w.some(q=>x>=q.x-m&&x<=q.x+q.w+m&&y>=q.y-m&&y<=q.y+q.h+m);
const room=f=>{let r=rooms.get(f);if(!r){r={f,ps:new Map(),ar:[],ev:[],bo:undefined,w:wallsFor(f),pk:[],pkv:0,sp:0,pid:1};rooms.set(f,r);for(let i=0;i<Math.floor(ECON.maxPick*.6);i++)spawnPick(r,ECON.pickVal)}return r};
const mkEnt=o=>Object.assign({a:0,ma:0,d:0,fire:false,dcd:0,dash:0,charge:0,charging:false,rec:0,hp:100,kills:0,tk:0,vx:0,vy:0,spd:290,c:{...DEF},floor:0,bot:false,av:0,pa:0,cwl:0,deaths:0,best:1,gi:0,hurt:0,ammo:0,gq:[],pkv:-1,rank:0,top3:false,alive:0,skin:'classic',token:null,owner:null,acct:null,session:null},o);
function spawnPos(r){for(let i=0;i<60;i++){const x=R(150,A-150),y=R(150,A-150);if(!hitWall(r.w,x,y,50))return[x,y]}return[150,150]}
function pushOut(p,w){
  for(const q of w){
    const cx=Math.max(q.x,Math.min(p.x,q.x+q.w)),cy=Math.max(q.y,Math.min(p.y,q.y+q.h)),dx=p.x-cx,dy=p.y-cy,d=Math.hypot(dx,dy);
    if(d>=18)continue;
    if(d>0){p.x+=dx/d*(18-d);p.y+=dy/d*(18-d)}
    else{const l=p.x-q.x,rr=q.x+q.w-p.x,t=p.y-q.y,b=q.y+q.h-p.y,m=Math.min(l,rr,t,b);
      if(m===l)p.x=q.x-18;else if(m===rr)p.x=q.x+q.w+18;else if(m===t)p.y=q.y-18;else p.y=q.y+q.h+18}
  }
}
function move(p,w){const dx=p.vx*DT,dy=p.vy*DT,n=Math.max(1,Math.ceil(Math.hypot(dx,dy)/10));
  for(let i=0;i<n;i++){p.x=Math.max(18,Math.min(A-18,p.x+dx/n));p.y=Math.max(18,Math.min(A-18,p.y+dy/n));pushOut(p,w)}}
function place(p,f){
  if(p.floor)rooms.get(p.floor)?.ps.delete(p.id);
  const r=room(f),[sx,sy]=spawnPos(r);
  Object.assign(p,{floor:f,x:sx,y:sy,vx:0,vy:0,hp:100,dash:0,kills:0,charge:0,charging:false,rec:0,hurt:0,pkv:-1});
  p.best=Math.max(p.best,f);r.ps.set(p.id,p);
}
function spawnBot(r){const [sx,sy]=spawnPos(r);const b=mkEnt({id:nid++,name:'Bot',skin:'bot',hue:Math.round(R(0,360)),bot:true,floor:r.f,x:sx,y:sy,wt:0,want:1,err:0});r.ps.set(b.id,b)}
function doDash(p){if(p.dcd>0)return;p.dash=p.c.dashTime;p.dcd=p.c.dashCd;p.cwl=p.c.curveWin;p.vx=Math.cos(p.ma)*p.c.dashSpd;p.vy=Math.sin(p.ma)*p.c.dashSpd;
  const r=rooms.get(p.floor);if(r)r.ev.push([Math.round(p.x),Math.round(p.y),p.hue,4,p.id])}
function muzzle(p,r){const x=p.x+Math.cos(p.a)*18,y=p.y+Math.sin(p.a)*18;return hitWall(r.w,x,y)?[p.x,p.y]:[x,y]}
// ---- arrows on the floor, points ----
const pr=n=>6+Math.min(16,Math.sqrt(n)*2.2);   // pickup radius grows with the pile
function spawnPick(r,n,x,y,drop){if(x===undefined){const sp=spawnPos(r);x=sp[0];y=sp[1]}r.pk.push({id:r.pid++,x:Math.round(x),y:Math.round(y),n,drop:!!drop,exp:drop?Date.now()+ECON.dropLife*1000:0});r.pkv++}
function collect(p,r){
  for(let i=r.pk.length-1;i>=0;i--){
    const k=r.pk[i];if(Math.hypot(k.x-p.x,k.y-p.y)>=18+pr(k.n))continue;
    let take=k.n;if(p.c.quiverCap>0)take=Math.min(take,Math.max(0,p.c.quiverCap-p.ammo));if(take<=0)continue;
    p.ammo+=take;k.n-=take;r.ev.push([k.x,k.y,p.hue,5,p.id,take]);if(k.n<=0)r.pk.splice(i,1);r.pkv++;
  }
}
function earn(p,base,why){   // points = base x floor bonus x top-3 bonus
  let m=1+ECON.floorMult*(p.floor-1);if(p.top3)m*=ECON.topMult;m=Math.min(m,ECON.multCap);
  const n=Math.round(base*m);if(n>0){give(p,n);p.gq.push([n,why,p.top3?1:0])}
}
function reward(k,v){
  if(v.bot){earn(k,ECON.botKill,'kill');return}
  earn(k,ECON.kill+Math.min(ECON.bonusCap,Math.floor(v.ammo/ECON.quiverDiv)),'kill');          // fatter quiver = bigger reward
  if(v.top3&&v.rank>=1&&v.rank<=3)earn(k,[ECON.bounty1,ECON.bounty2,ECON.bounty3][v.rank-1],'bounty'+v.rank);   // bounty on the leaderboard
}
function loose(p,r){
  if(!p.bot&&!p.c.infAmmo)p.ammo=Math.max(0,p.ammo-1);
  const c=p.c,lo=Math.min(c.minSpd,c.maxSpd),hi=Math.max(c.minSpd,c.maxSpd),s=lo+(hi-lo)*Math.min(1,p.charge/c.maxCharge);
  // curve shot: dash, then flick your aim and release inside the window; turn rate follows how fast the aim was swung
  let w=0;if(!p.bot&&p.cwl>0&&Math.abs(p.av)>2){w=Math.max(-2.2,Math.min(2.2,p.av*.12*c.curveK));p.cwl=0}
  const m=muzzle(p,r);
  r.ar.push({x:m[0],y:m[1],vx:Math.cos(p.a)*s,vy:Math.sin(p.a)*s,l:c.arrowLife,o:p.id,w,d:c.arrowDmg*(p.bot?BD.dmg:1),k:c.bounceK,sh:c.selfHit,b:0});
  r.ev.push([Math.round(m[0]),Math.round(m[1]),p.hue,3,p.id,+Math.min(1,p.charge/c.maxCharge).toFixed(2)]);
}
function wallStep(a,r,h){   // billiard bounce: flip the velocity component that hit the wall
  if(a.w){const c=Math.cos(a.w*h),s=Math.sin(a.w*h),x=a.vx;a.vx=x*c-a.vy*s;a.vy=x*s+a.vy*c}
  const px=a.x,py=a.y;let nx=px+a.vx*h,ny=py+a.vy*h;
  const bx=hitWall(r.w,nx,py),by=hitWall(r.w,px,ny);let bounced=false;
  if(bx||by){if(bx){a.vx=-a.vx;nx=px}if(by){a.vy=-a.vy;ny=py}bounced=true}
  else if(hitWall(r.w,nx,ny)){a.vx=-a.vx;a.vy=-a.vy;nx=px;ny=py;bounced=true}
  if(bounced){a.b++;a.vx*=a.k;a.vy*=a.k;r.ev.push([Math.round(px),Math.round(py),40,2])}
  a.x=nx;a.y=ny;a.l-=h;
}
function botAI(b,r){
  let t=null,bd=BD.sight;
  for(const o of r.ps.values()){if(o===b)continue;const d=Math.hypot(o.x-b.x,o.y-b.y);if(d<bd){bd=d;t=o}}
  b.spd=BD.speed+r.f*8*BD.floorScale;
  if(t){
    const ta=Math.atan2(t.y-b.y,t.x-b.x),acc=Math.max(.04,BD.aimErr-r.f*.04*BD.floorScale);
    if(!b.charging)b.err=R(-acc,acc);
    b.a=ta+b.err;
    const dir=bd>280?1:-.3,side=Math.sin(Date.now()/700+b.hue)*.8;
    b.ma=Math.atan2(Math.sin(ta)*dir+Math.cos(ta)*side,Math.cos(ta)*dir-Math.sin(ta)*side);b.d=90;
    if(b.fire&&b.charge>=b.want)b.fire=false;
    else if(!b.fire&&!b.charging&&b.rec<=0){b.fire=true;b.want=R(.3,1)*b.c.maxCharge}
    if(b.hp<50&&Math.random()<DT*BD.dash)doDash(b);
  }else{b.fire=false;b.wt-=DT;if(b.wt<=0){b.wt=R(1,3);b.ma=R(0,6.28);b.a=b.ma}b.d=60}
}
wss.on('connection',(ws,req)=>{
  const p=mkEnt({id:nid++,ws,name:'player',hue:Math.round(R(0,360)),dev:false});ws.p=p;
  p.ip=((req&&req.headers['x-forwarded-for'])||'').split(',')[0].trim()||(req&&req.socket.remoteAddress)||'?';
  const err=m=>ws.send(JSON.stringify({t:'acct',err:m}));
  const bind=async(acct,session)=>{const old=p.owner;p.acct=acct;p.session=session;p.owner=acct?'a:'+acct.id:'g:'+p.token;await getProfile(p.owner);p.skin=prof(p).skin;return old};
  ws.on('message',async m=>{
    if(m.length>400)return;
    let d;try{d=JSON.parse(m)}catch{return}
    try{
      if(d.t==='auth'){
        const t=String(d.token||'');if(p.token||!/^[\w-]{16,64}$/.test(t))return;
        p.token=t;p.dev=String(d.key||'')===DEV_KEY;
        let a=null;if(/^[a-f0-9]{64}$/.test(String(d.session||'')))a=await store.session(d.session);
        await bind(a&&{id:a.id,email:a.email,name:a.name},a?d.session:null);
        sendProf(p);if(p.dev){ws.send(JSON.stringify({t:'bd',v:BD}));ws.send(JSON.stringify({t:'econ',v:ECON}))}return;
      }
      if(!p.owner)return;
      if(d.t==='register'||d.t==='login'){
        if(p.floor||p.busy)return;
        if(d.t==='register'&&p.acct)return err('Sign out first.');
        p.busy=true;
        try{
          if(limited(p.ip))return err('Too many attempts. Please wait a few minutes.');
          const email=String(d.email||'').trim().toLowerCase(),pw=String(d.pass||'');
          let acct;
          if(d.t==='register'){
            if(email.length>254||!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email))return err('Please enter a valid email address.');
            if(pw.length<8||pw.length>128)return err('Password must be 8 to 128 characters.');
            const name=(String(d.name||'').trim()||email.split('@')[0]).slice(0,12);
            let id;try{id=await store.createAccount(email,name,await hashPw(pw))}catch(e){if(e.code==='23505')return err('That email already has an account. Try signing in.');throw e}
            const g=await getProfile(p.owner),ap=await getProfile('a:'+id);          // guest progress moves into the new account
            Object.assign(ap,{points:g.points,owned:[...g.owned],skin:g.skin});Object.assign(g,DEFPROF());dirtyP.add(p.owner);dirtyP.add('a:'+id);
            acct={id,email,name};
          }else{
            const a=await store.account(email);if(!a||!(await checkPw(pw,a.hash)))return err('Wrong email or password.');
            acct={id:a.id,email:a.email,name:a.name};
          }
          const session=crypto.randomBytes(32).toString('hex');await store.newSession(acct.id,session);
          const old=await bind(acct,session);ws.send(JSON.stringify({t:'acct',ok:true,session,name:acct.name}));sendProf(p);release(old,ws);
        }finally{p.busy=false}
        return;
      }
      if(d.t==='logout'){
        if(!p.acct||p.floor||p.busy)return;p.busy=true;
        try{await store.delSession(p.session);const old=await bind(null,null);ws.send(JSON.stringify({t:'acct',ok:true,out:true}));sendProf(p);release(old,ws)}finally{p.busy=false}
        return;
      }
      if(d.t==='delacct'){   // permanent: removes the account, its sessions, points and skins
        if(!p.acct||p.floor||p.busy)return;p.busy=true;
        try{
          const a=await store.account(p.acct.email);
          if(limited(p.ip)||!a||!(await checkPw(String(d.pass||''),a.hash)))return err('Wrong password.');
          await store.deleteAccount(a.id);const old=p.owner;cache.delete(old);dirtyP.delete(old);
          await bind(null,null);ws.send(JSON.stringify({t:'acct',ok:true,out:true}));sendProf(p);
        }finally{p.busy=false}
        return;
      }
      if(d.t==='join'){if(p.floor)return;p.name=String(d.name||p.acct?.name||'player').slice(0,12);p.skin=prof(p).skin;p.deaths=0;p.best=1;p.kills=0;p.tk=0;p.ammo=p.c.startAmmo;p.alive=0;p.gq=[];place(p,1);return}
      if(d.t==='buy'){const s=SK.get(String(d.id)),x=prof(p);if(!s||x.owned.includes(String(d.id))||x.points<s.price)return;x.points-=s.price;x.owned.push(String(d.id));dirtyP.add(p.owner);sendProf(p);return}
      if(d.t==='equip'){const x=prof(p),id=String(d.id);if(!x.owned.includes(id))return;x.skin=id;p.skin=id;dirtyP.add(p.owner);sendProf(p);return}
      if(!p.floor)return;
      if(d.t==='in'){const na=num(d.a,0,7);if(!p.gi){p.gi=1;p.pa=na}p.a=na;p.ma=d.m===undefined?na:num(d.m,0,7);p.d=Math.max(0,num(d.d,0));p.fire=!!d.f}
      else if(d.t==='dash')doDash(p);
      else if(!p.dev)return;
      else if(d.t==='cfg'){if(d.k==='god'||d.k==='selfHit'||d.k==='healOn'||d.k==='infAmmo')p.c[d.k]=!!d.v;else if(LIM[d.k])p.c[d.k]=cl(d.v,LIM[d.k],DEF[d.k])}
      else if(d.t==='floor')place(p,Math.max(1,Math.min(99,Math.round(num(d.v,1)))));
      else if(d.t==='bots'){const n=Math.round(num(d.v,-1,100));room(p.floor).bo=n<0?undefined:Math.min(40,n)}
      else if(d.t==='econ'||d.t==='econreset'||d.t==='giveammo'){
        if(d.t==='giveammo')p.ammo+=Math.round(num(d.v,50,10000));
        else{if(d.t==='econ'&&Object.hasOwn(ELIM,d.k))ECON[d.k]=cl(d.v,ELIM[d.k],ECON[d.k]);if(d.t==='econreset')Object.assign(ECON,ECONDEF);
          for(const c of wss.clients||[])if(c.p?.dev&&c.readyState===1)c.send(JSON.stringify({t:'econ',v:ECON}))}
      }
      else if(d.t==='bd'||d.t==='bdpreset'){
        if(d.t==='bd'&&Object.hasOwn(BLIM,d.k))BD[d.k]=cl(d.v,BLIM[d.k],BD[d.k]);
        if(d.t==='bdpreset'&&Object.hasOwn(PRESETS,d.v))Object.assign(BD,PRESETS[d.v]);
        for(const c of wss.clients||[])if(c.p?.dev&&c.readyState===1)c.send(JSON.stringify({t:'bd',v:BD}));
      }
    }catch(e){console.error('message error:',e.message);try{err('Something went wrong. Please try again.')}catch{}}
  });
  ws.on('close',()=>{rooms.get(p.floor)?.ps.delete(p.id);release(p.owner,ws)});
});
function tick(){
  if(++lbT%10===0){   // leaderboard = biggest quivers; ranks decide the top-3 rules
    const hs=[...rooms.values()].flatMap(r=>[...r.ps.values()].filter(p=>!p.bot)).sort((a,b)=>b.ammo-a.ammo||b.floor-a.floor||b.tk-a.tk);
    hs.forEach((p,i)=>{p.rank=i+1;p.top3=hs.length>=ECON.topMin&&i<3});lb=hs.slice(0,5).map(p=>[p.id,p.name,p.ammo,p.floor]);
  }
  for(const r of [...rooms.values()]){
    if(![...r.ps.values()].some(p=>!p.bot)){rooms.delete(r.f);continue}
    {const n0=r.pk.length;r.pk=r.pk.filter(k=>!k.exp||k.exp>Date.now());if(r.pk.length!==n0)r.pkv++;   // drops expire, ambient arrows keep spawning up to the cap
     let nat=r.pk.reduce((c,k)=>c+(k.drop?0:1),0);r.sp+=ECON.spawnRate*DT;while(r.sp>=1){r.sp-=1;if(nat<ECON.maxPick){spawnPick(r,ECON.pickVal);nat++}}}
    const target=r.bo??Math.min(4+2*r.f,16),bots=[...r.ps.values()].filter(p=>p.bot);
    for(let n=bots.length;n<target;n++)spawnBot(r);
    for(let n=bots.length;n>target;n--)r.ps.delete(bots.pop().id);
    for(const p of r.ps.values()){
      if(p.bot)botAI(p,r);
      if(!p.bot){let da=p.a-p.pa;da=Math.atan2(Math.sin(da),Math.cos(da))/DT;p.pa=p.a;p.av=Math.abs(da)>Math.abs(p.av)?da:p.av*Math.exp(-DT/.25);p.av=Math.max(-40,Math.min(40,p.av))}
      p.cwl-=DT;
      if(p.dash<=0){const s=(p.bot?p.spd:p.c.speed)*Math.min(1,p.d/90);p.vx=Math.cos(p.ma)*s;p.vy=Math.sin(p.ma)*s}
      p.dash-=DT;p.dcd-=DT;p.rec-=DT;
      move(p,r.w);
      if(!p.bot){if(r.pk.length)collect(p,r);p.alive+=DT;if(p.alive>=ECON.surviveEvery){p.alive-=ECON.surviveEvery;earn(p,ECON.survive,'time')}}
      if(p.fire&&p.rec<=0&&(p.charging||p.bot||p.c.infAmmo||p.ammo>0)){p.charging=true;p.charge=Math.min(p.c.maxCharge,p.charge+DT)}
      else if(p.charging&&!p.fire){loose(p,r);p.charging=false;p.charge=0;p.rec=p.bot?BD.reload:p.c.rec}
      // healing: not shot at recently, not drawing or shooting. Gained health is kept when you start shooting again.
      p.hurt-=DT;if(!p.bot&&p.c.healOn&&p.hurt<=0&&!p.fire&&!p.charging&&p.rec<=0&&p.hp<100)p.hp=Math.min(100,p.hp+100/p.c.healTime*DT);
    }
    for(const a of r.ar){
     const n=Math.max(1,Math.ceil(Math.hypot(a.vx,a.vy)*DT/8)),h=DT/n;
     for(let st=0;st<n&&a.l>0;st++){
      const px=a.x,py=a.y;wallStep(a,r,h);
      if(a.x<0||a.y<0||a.x>A||a.y>A){a.l=0;break}
      for(const v of r.ps.values()){
        if((v.id===a.o&&!(a.b&&a.sh))||v.dash>0||seg(v.x,v.y,px,py,a.x,a.y)>=22)continue;   // owner is only hittable by their own bounced arrow
        a.l=0;r.ev.push([Math.round(a.x),Math.round(a.y),v.hue,0,v.id]);
        if(v.c.god)break;
        v.hp-=a.d;v.hurt=v.c.healDelay;
        if(v.hp<=0){
          r.ev.push([Math.round(v.x),Math.round(v.y),v.hue,1,a.o,v.id]);
          const k=r.ps.get(a.o),credit=k&&k!==v&&!k.bot;
          {const dn=v.bot?ECON.botDrop:Math.round(v.ammo*ECON.dropPct);if(dn>0)spawnPick(r,dn,v.x,v.y,true)}   // a knocked-out player drops their whole quiver as one pile
          if(credit){k.tk++;reward(k,v)}
          if(v.bot)r.ps.delete(v.id);
          else if(++v.deaths>=v.c.lives){r.ps.delete(v.id);v.floor=0;v.fire=false;if(v.ws.readyState===1)v.ws.send(JSON.stringify({t:'over',best:v.best,tk:v.tk,lives:v.c.lives}))}   // out of lives: home screen
          else{place(v,Math.max(1,r.f-1));v.ammo=v.c.startAmmo}                                                    // knocked out: drop a floor
          if(credit&&++k.kills>=k.c.need){earn(k,ECON.floorPts+ECON.floorStep*(r.f-1),'floor');place(k,r.f+1)}                    // climb
        }
        break;
      }
     }
    }
    r.ar=r.ar.filter(a=>a.l>0);
    const P=[...r.ps.values()];
    const pl=P.map(p=>[p.id,Math.round(p.x),Math.round(p.y),+p.a.toFixed(2),Math.round(p.hp),p.hue,p.dash>0?1:0,p.name,p.charging?+(p.charge/p.c.maxCharge).toFixed(2):0,p.bot?1:0,p.skin,p.ammo]);
    const wl=r.w.map(q=>[q.x,q.y,q.w,q.h]),ar=r.ar.map(a=>[Math.round(a.x),Math.round(a.y),Math.round(a.vx),Math.round(a.vy),a.o,a.w?1:0]);
    const pkl=r.pk.map(k=>[k.id,k.x,k.y,k.n,k.drop?1:0]);
    for(const p of P)if(!p.bot&&p.ws.readyState===1){
      const m={t:'s',id:p.id,fl:r.f,k:p.kills,nd:p.c.need,q:p.ammo,rk:p.rank,t3:p.top3?1:0,gq:p.gq.splice(0),lv:p.c.lives-p.deaths,pt:(prof(p)||{}).points||0,dcd:Math.max(0,+p.dcd.toFixed(2)),dm:p.c.dashCd,cw:+Math.max(0,p.cwl).toFixed(2),lb,w:wl,p:pl,a:ar,e:r.ev};
      if(p.pkv!==r.pkv){m.pk=pkl;p.pkv=r.pkv}   // floor arrows are only re-sent when they change
      p.ws.send(JSON.stringify(m))}
    r.ev=[];
  }
}
function seg(px,py,x1,y1,x2,y2){const dx=x2-x1,dy=y2-y1,l=dx*dx+dy*dy;let t=l?((px-x1)*dx+(py-y1)*dy)/l:0;t=Math.max(0,Math.min(1,t));return Math.hypot(px-(x1+dx*t),py-(y1+dy*t))}
setInterval(()=>{try{tick()}catch(e){console.error('tick error:',e)}},1000/TICK);   // one bad tick must never take the server down
if(require.main===module)store.init().then(()=>srv.listen(PORT,()=>console.log('imoveryou.io on http://localhost:'+PORT))).catch(e=>{console.error('startup failed:',e);process.exit(1)});
module.exports={rooms,tick,wss,srv,BD,ECON,cache,store,flushProfiles};
