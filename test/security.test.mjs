import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp,parseDriveLink,safeGoogleLink } from '../server.mjs';

test('reject broken and non-Google links',()=>{
  assert.equal(parseDriveLink('https://drive.google.com/drive/folders/abcdefghijklmnop?resourcekey=0-foo').id,'abcdefghijklmnop');
  for(const x of ['http://drive.google.com/file/d/abcdefghijklmnop','https://evil.example/file/d/abcdefghijklmnop','https://drive.google.com.evil.example/file/d/abcdefghijklmnop','https://drive.google.com/file/d/abc','https://evil.example/?id=abcdefghijklmnop','https://user@drive.google.com/file/d/abcdefghijklmnop']) assert.throws(()=>parseDriveLink(x));
});

test('browser links restricted to official Google hosts',()=>{
  assert.ok(safeGoogleLink('https://drive.google.com/uc?id=example'));
  for(const u of ['javascript:alert(1)','https://evil.example/file','https://drive.google.com.evil.example/','https://user:pass@drive.google.com/','http://drive.google.com/file'])assert.equal(safeGoogleLink(u),'');
});
test('two users, recursive metadata import, direct browser links, access control, CSRF, no file storage',async()=>{
  const root='rootFolder00001',nested='nestedFolder001',fid='documentFile0001',origin='http://localhost:3000';
  let byteRequests=0;const mock=async(url)=>{const u=new URL(url);assert.equal(u.hostname,'www.googleapis.com');const path=u.pathname;
    if(path.endsWith('/files')&&u.searchParams.get('q').includes(root))return Response.json({files:[{id:nested,name:'Lectures',mimeType:'application/vnd.google-apps.folder'}]});
    if(path.endsWith('/files')&&u.searchParams.get('q').includes(nested))return Response.json({files:[{id:fid,name:'Lecture 04.pdf',mimeType:'application/pdf',size:'8',webContentLink:'https://drive.google.com/uc?export=download&id='+fid,capabilities:{canDownload:true}}]});
    if(path.endsWith(root))return Response.json({id:root,name:'Biochemistry',mimeType:'application/vnd.google-apps.folder'});
    if(path.endsWith(fid)&&u.searchParams.get('alt')==='media'){byteRequests++;throw Error('The server must never request bytes');}
    if(path.endsWith(fid))return Response.json({id:fid,name:'Lecture 04.pdf',mimeType:'application/pdf',size:'8',capabilities:{canDownload:true}});
    return new Response('missing',{status:404});
  };
  const temp=await mkdtemp(join(tmpdir(),'organizer-'));
  const app=await createApp({dataDir:temp,googleKey:'TEST',fetch:mock,origin});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
  const req=async(p,method='GET',data,cookie='',override=origin)=>{
    const response=await fetch(base+p,{method,headers:{origin:override,...(cookie?{cookie}:{}),...(data!==undefined?{'content-type':'application/json'}:{})},body:data===undefined?undefined:JSON.stringify(data)});return response
  };
  try{
    const register=async(email)=>{const r=await req('/api/auth/signup','POST',{email,password:'testing-a-password'});assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0]};
    const a=await register('a@example.com'),b=await register('b@example.com');
    assert.equal((await req('/api/library')).status,401);
    assert.equal((await req('/api/import','POST',{links:'https://drive.google.com/drive/folders/'+root},a,'https://evil.example')).status,403);
    const imported=await req('/api/import','POST',{links:'https://drive.google.com/drive/folders/'+root},a);const imp=await imported.json();assert.equal(imp.results[0].ok,true,JSON.stringify(imp));assert.equal(imp.results[0].count,1);
    const lib=await(await req('/api/library','GET',undefined,a)).json();assert.equal(lib.files.length,1);const f=lib.files[0];assert.equal(f.path,'Lectures');assert.equal(f.name,'Lecture 04.pdf');assert.equal(f.direct_url,'https://drive.google.com/uc?export=download&id='+fid);assert.ok(!('copy_id' in f));
    assert.equal((await(await req('/api/library','GET',undefined,b)).json()).files.length,0);
    assert.equal((await req('/api/files/'+f.id,'PATCH',{starred:true},b)).status,404);
    assert.equal((await req('/api/files/'+f.id+'/download','GET',undefined,b)).status,404);
    assert.equal((await req('/api/files/'+f.id+'/copy','POST',{},b)).status,404);
    const note=await(await req('/api/notes','POST',{fileId:f.id,title:'my note',body:'Private text'},a)).json();
    assert.equal((await req('/api/notes/'+note.id,'PATCH',{title:'attack',body:'no'},b)).status,404);
    assert.equal((await req('/api/notes','POST',{fileId:f.id,title:'attack'},b)).status,404);
    assert.equal((await req('/api/files/'+f.id+'/copy','POST',{},a)).status,404);
    assert.equal((await req('/api/files/'+f.id+'/download','GET',undefined,a)).status,404);
    assert.equal((await req('/api/sources/'+lib.sources[0].id,'DELETE',{},b)).status,404);
    assert.equal((await req('/api/sources/'+lib.sources[0].id+'/refresh','POST',{},b)).status,404);
    assert.equal((await req('/api/sources/'+lib.sources[0].id+'/refresh','POST',{},a)).status,200);
    assert.equal(byteRequests,0);
    assert.ok(!(await readdir(temp)).includes('private-files'));
    assert.equal((await req('/api/auth/logout','POST',{},a)).status,200);
    assert.equal((await req('/api/library','GET',undefined,a)).status,401);
  }finally{await app.close();await rm(temp,{recursive:true,force:true})}
});
