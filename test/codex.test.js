import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {reloadCodexHooks, reloadCodexProfiles, reloadMessage} from '../src/codex.js';
import {isolateDesktopRoots} from './helpers.js';

test.beforeEach(isolateDesktopRoots);

async function server(t,handle) {
  const root=await mkdtemp(join(tmpdir(),'doomer-codex-reload-'));
  const path=join(root,'server.sock');
  const http=createServer();const wss=new WebSocketServer({server:http});
  wss.on('connection',socket=>socket.on('message',data=>handle(socket,JSON.parse(data))));
  http.listen(path);await once(http,'listening');
  t.after(async()=>{for(const client of wss.clients)client.terminate();await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>http.close(resolve));await rm(root,{recursive:true,force:true});});
  return path;
}

test('reload uses empty config edits and preserves hook trust',async t=>{
  const messages=[];
  const path=await server(t,(socket,message)=>{
    messages.push(message);
    if(message.method==='initialize')socket.send(JSON.stringify({id:message.id,result:{}}));
    if(message.method==='config/batchWrite')socket.send(JSON.stringify({id:message.id,result:{status:'ok'}}));
  });
  const result=await reloadCodexHooks({socketPath:path});
  assert.equal(result.reloaded,true);assert.equal(result.restartRequired,false);assert.equal(result.trust,'user_managed');
  assert.deepEqual(messages.map(m=>m.method),['initialize','initialized','config/batchWrite']);
  assert.deepEqual(messages.at(-1).params,{edits:[],reloadUserConfig:true});
});

test('unsupported servers return an explicit restart fallback',async t=>{
  const path=await server(t,(socket,message)=>{
    if(message.method==='initialize')socket.send(JSON.stringify({id:message.id,result:{}}));
    if(message.method==='config/batchWrite')socket.send(JSON.stringify({id:message.id,error:{code:-32601,message:'Method not found'}}));
  });
  const result=await reloadCodexHooks({socketPath:path});
  assert.equal(result.reloaded,false);assert.equal(result.restartRequired,true);assert.match(result.reason,/Method not found/);
});

test('unresponsive servers time out instead of hanging installation',async t=>{
  const path=await server(t,()=>{});
  const result=await reloadCodexHooks({socketPath:path,timeout:100});
  assert.equal(result.reloaded,false);assert.match(result.reason,/timed out/);
});

test('missing control sockets do not claim a reload',async()=>{
  const result=await reloadCodexHooks({socketPath:join(tmpdir(),'missing-doomer-control-socket')});
  assert.equal(result.reloaded,false);assert.equal(result.restartRequired,true);
});

test('a socket override reloads only the invoking profile and preserves other restart requirements', async t => {
  const root = await mkdtemp(join(tmpdir(),'doomer-codex-profiles-'));
  const home = process.env.CODEX_HOME;
  const override = process.env.DOOMER_CODEX_SOCKET;
  t.after(async () => {
    if (home === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = home;
    if (override === undefined) delete process.env.DOOMER_CODEX_SOCKET; else process.env.DOOMER_CODEX_SOCKET = override;
    await rm(root,{recursive:true,force:true});
  });
  let reloads = 0;
  process.env.CODEX_HOME = root;
  process.env.DOOMER_CODEX_SOCKET = await server(t,(socket,message) => {
    if (message.method === 'initialize') socket.send(JSON.stringify({id:message.id,result:{}}));
    if (message.method === 'config/batchWrite') {
      reloads++;
      socket.send(JSON.stringify({id:message.id,result:{status:'ok'}}));
    }
  });
  const other = join(root,'other','hooks.json');
  const result = await reloadCodexProfiles([join(root,'hooks.json'),other]);
  assert.equal(reloads,1);
  assert.equal(result.reloaded,false);
  assert.equal(result.restartRequired,true);
  assert.equal(result.profiles[0].reloaded,true);
  assert.equal(result.profiles[1].reloaded,false);
  assert.ok(result.reason.includes(other));
});

test('reload discovers installed handlers when diagnostics supply no paths and skips unrelated homes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doomer-reload-'));
  const active = join(root, '.codex');
  const unrelated = join(root, '.codex-other');
  const env = { HOME: root, USERPROFILE: root, DOOMER_HOME: join(root, 'state'),
    DOOMER_DEV_INSTALL: '0', CODEX_HOME: active, DOOMER_CODEX_SOCKET: '' };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive:true, force:true });
  });
  Object.assign(process.env, env);
  await mkdir(active);
  await mkdir(unrelated);
  await writeFile(join(unrelated,'config.toml'), '# initialized');
  const empty = await reloadCodexProfiles();
  assert.equal(empty.skipped, true);
  assert.equal(empty.reloaded, false);
  assert.equal(empty.restartRequired, false);
  assert.match(reloadMessage(empty), /No Codex profiles/);

  const file = join(active, 'hooks.json');
  await writeFile(file, JSON.stringify({ hooks: { Stop: [{ hooks: [
    { type:'command', command:'doomer watch agent --agent=codex --owner=doomer-node' },
  ] }] } }));
  process.env.DOOMER_CODEX_SOCKET = await server(t,(socket,message) => {
    if (message.method === 'initialize') socket.send(JSON.stringify({id:message.id,result:{}}));
    if (message.method === 'config/batchWrite') socket.send(JSON.stringify({id:message.id,result:{status:'ok'}}));
  });
  for (const files of [undefined, []]) {
    const result = await reloadCodexProfiles(files);
    assert.deepEqual(result.profiles.map(p => p.file), [file]);
    assert.equal(result.reloaded, true);
    assert.equal(result.restartRequired, false);
  }
});
