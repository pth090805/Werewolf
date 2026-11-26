import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

type Role = 'Dân làng'|'Tiên tri'|'Bảo vệ'|'Phù thủy'|'Thợ săn'|'Cupid'|'Ma Sói'|'Sói con'|'Sói trắng';
type Player = { id:string; name:string; avatar:number; ready:boolean; alive:boolean; role?:Role };
type Room = { code:string; host:string; max:number; locked:boolean; players:Player[]; phase:'lobby'|'night'|'day'|'vote'|'ended'; round:number; votes:Record<string,string>; night:Record<string,string>; timer?:ReturnType<typeof setTimeout>; deadline?:number };
const rooms = new Map<string,Room>();
const app = express();
const httpServer = createServer(app);
const allowedOrigin=process.env.FRONTEND_URL||'*';
const io = new Server(httpServer, { cors:{ origin:allowedOrigin } });
const rolesFor = (n:number):Role[] => { const r:Role[]=['Tiên tri','Bảo vệ']; const wolves=n>=13?4:n>=9?3:2; for(let i=0;i<wolves;i++)r.push('Ma Sói'); if(n>=7)r.push('Phù thủy'); if(n>=9)r.push('Thợ săn'); if(n>=11)r.push('Cupid'); while(r.length<n)r.push('Dân làng'); return r.slice(0,n); };
const publicRoom=(room:Room)=>({...room,players:room.players.map(p=>({...p,role:undefined})),timer:undefined});
const state=(room:Room, viewer?:string)=>({...publicRoom(room),players:room.players.map(p=>({...p,role:p.id===viewer?p.role:undefined})),you:room.players.find(p=>p.id===viewer),deadline:room.deadline});
const emitRoom=(room:Room)=>io.to(room.code).emit('room:update',publicRoom(room));
const code=()=>{let s=''; do{s=Math.random().toString(36).slice(2,8).toUpperCase()}while(rooms.has(s)); return s;};
function win(room:Room){const alive=room.players.filter(p=>p.alive),wolves=alive.filter(p=>p.role==='Ma Sói'||p.role==='Sói con'); if(!wolves.length)return 'Phe Dân làng'; if(wolves.length>=alive.length-wolves.length)return 'Phe Ma Sói'; return undefined;}
function broadcast(room:Room){io.to(room.code).emit('game:state',state(room));}
function phase(room:Room,next:Room['phase']){room.phase=next;room.votes={};room.night={};room.deadline=Date.now()+ (next==='night'?45000:next==='day'?60000:30000); clearTimeout(room.timer);room.timer=setTimeout(()=>advance(room),Math.max(1,room.deadline-Date.now()));broadcast(room);}
function advance(room:Room){if(room.phase==='night'){const wolfIds=room.players.filter(p=>p.alive&&(p.role==='Ma Sói'||p.role==='Sói con')).map(p=>p.id);const target=wolfIds.map(id=>room.night[id]).filter(Boolean)[0];if(target){const victim=room.players.find(p=>p.id===target);if(victim)victim.alive=false;} const result=win(room);if(result){room.phase='ended';io.to(room.code).emit('game:ended',{winner:result,room:publicRoom(room)});return;} phase(room,'day');}else if(room.phase==='day')phase(room,'vote');else if(room.phase==='vote'){const counts:Record<string,number>={};Object.values(room.votes).forEach(v=>counts[v]=(counts[v]||0)+1);const top=Object.entries(counts).sort((a,b)=>b[1]-a[1]);if(top.length&&(!top[1]||top[0][1]>top[1][1])){const victim=room.players.find(p=>p.id===top[0][0]);if(victim)victim.alive=false;}const result=win(room);if(result){room.phase='ended';io.to(room.code).emit('game:ended',{winner:result,room:publicRoom(room)});return;}room.round++;phase(room,'night');}}
function assign(room:Room){const rs=rolesFor(room.players.length).sort(()=>Math.random()-.5); room.players.forEach((p,i)=>{p.role=rs[i];p.alive=true}); room.round=1;phase(room,'night');}
io.on('connection',socket=>{
  socket.on('room:create',({name,max=8,avatar=0},cb)=>{const c=code();const p={id:socket.id,name,avatar,ready:true,alive:true};const room={code:c,host:socket.id,max,locked:false,players:[p],phase:'lobby',round:0,votes:{},night:{}} as Room;rooms.set(c,room);socket.join(c);cb({room:publicRoom(room),me:p});});
  socket.on('room:join',({code,name,avatar=0},cb)=>{const room=rooms.get(code?.toUpperCase());if(!room)return cb({error:'Không tìm thấy phòng.'});if(room.locked||room.players.length>=room.max)return cb({error:'Phòng đã đầy hoặc bị khóa.'});const p={id:socket.id,name,avatar,ready:false,alive:true};room.players.push(p);socket.join(room.code);cb({room:publicRoom(room),me:p});emitRoom(room);});
  socket.on('room:ready',({code,ready})=>{const r=rooms.get(code);const p=r?.players.find(x=>x.id===socket.id);if(p){p.ready=ready;emitRoom(r!)}});
  socket.on('room:start',({code})=>{const r=rooms.get(code);if(!r||r.host!==socket.id||r.players.length<6||r.players.some(p=>!p.ready))return;assign(r);r.players.forEach(p=>io.to(p.id).emit('game:state',state(r,p.id)));});
  socket.on('game:action',({code,target},cb=()=>{})=>{const r=rooms.get(code);const p=r?.players.find(x=>x.id===socket.id);const t=r?.players.find(x=>x.id===target);if(!r||!p||!t||!p.alive||!t.alive||r.phase==='ended')return cb({error:'Hành động không hợp lệ.'});if(r.phase==='night'&&p.role!=='Dân làng')r.night[p.id]=target; if(r.phase==='vote'&&target!==p.id)r.votes[p.id]=target;cb({ok:true});io.to(code).emit('game:progress',{votes:Object.keys(r.votes).length,night:Object.keys(r.night).length});});
  socket.on('chat:send',({code,text,channel='public'})=>{const r=rooms.get(code);const p=r?.players.find(x=>x.id===socket.id);if(!r||!p||!text?.trim()||(!p.alive&&channel==='public')||(channel==='wolves'&&!['Ma Sói','Sói con','Sói trắng'].includes(p.role||'')))return;io.to(code).emit('chat:message',{name:p.name,text:text.trim().slice(0,300),channel,avatar:p.avatar});});
  socket.on('disconnect',()=>{for(const r of rooms.values()){const i=r.players.findIndex(p=>p.id===socket.id);if(i<0)continue;r.players.splice(i,1);if(r.host===socket.id)r.host=r.players[0]?.id;if(!r.players.length)rooms.delete(r.code);else emitRoom(r);}});
});
const port=Number(process.env.PORT||3001);
httpServer.listen(port,()=>console.log(`Werewolf server listening on :${port}`));
