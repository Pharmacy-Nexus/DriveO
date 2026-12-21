import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/worker.mjs';

// D1-compatible prepared statements over SQLite, with no external credentials.
function database(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  return {
    prepare(sql){
      const st=()=>db.prepare(sql);
      let args=[];
      return {
        bind(...values){args=values;return this},
        first(){return st().get(...args)||null},
        run(){return {meta:st().run(...args)}},
        all(){return {results:st().all(...args)}}
      };
    },
    batch(statements){
      db.exec('BEGIN');
      try {const r=statements.map(s=>s.all());db.exec('COMMIT');return r}
      catch(e){db.exec('ROLLBACK');throw e}
    }
  };
}
test('Worker D1 ownership, session-bound OAuth, direct links and refresh',async()=>{
  const origin='https://driveo.example.org',folder='folder000000000',file='document0000000';
  let calls=0;
  const env={DB:database(),GOOGLE_API_KEY:'test',GOOGLE_CLIENT_ID:'client',GOOGLE_CLIENT_SECRET:'test',
    OAUTH_ENCRYPTION_KEY:'1'.repeat(64),testFetch:async(url,opts)=>{
      if(String(url)==='https://oauth2.googleapis.com/token')return Response.json({access_token:'test-access',expires_in:3600});
      assert.equal(url.origin,'https://www.googleapis.com');
      assert.equal(url.searchParams.has('alt'),false);
      assert.equal(opts.headers['X-Goog-Api-Key'],'test');
      calls++;
      if(url.pathname.endsWith(folder))return Response.json({id:folder,mimeType:'application/vnd.google-apps.folder',name:'Lectures'});
      return Response.json({files:[{id:file,name:'Week 1',mimeType:'application/pdf',size:'42',
        webContentLink:'https://drive.google.com/uc?id='+file,capabilities:{canDownload:true}}]});
    }};
  async function req(path,cookie='',method='GET',body={},from=origin){
    return worker.fetch(new Request(origin+path,{method,headers:{cookie,origin:from,'Content-Type':'application/json'},
      body:method==='GET'?undefined:JSON.stringify(body)}),env);
  }
  const account=async(email,path='signup')=>{
    const r=await req('/api/auth/'+path,'','POST',{email,proof:'a'.repeat(64)});
    assert.ok(r.ok,await r.text());return r.headers.get('set-cookie').split(';')[0];
  };
  const a=await account('a@example.org'),b=await account('b@example.org');
  assert.equal((await req('/api/library')).status,401);
  assert.equal((await req('/api/import',a,'POST',{},'https://elsewhere.test')).status,403);
  const input={links:'https://drive.google.com/drive/folders/'+folder};
  const imp=await req('/api/import',a,'POST',input);
  assert.equal((await imp.json()).results[0].count,1);
  const library=async c=>(await req('/api/library',c)).json();
  const data=await library(a),f=data.files[0],source='/api/sources/'+data.sources[0].id;
  assert.equal(f.direct_url,'https://drive.google.com/uc?id='+file);
  assert.equal((await library(b)).files.length,0);
  assert.equal((await req('/api/files/'+f.id,b,'PATCH',{starred:true})).status,404);
  assert.equal((await req('/api/files/'+f.id,a,'PATCH',{study_status:'done'})).status,200);
  assert.equal((await req(source+'/refresh',a,'POST')).status,200);
  assert.equal((await library(a)).files[0].study_status,'done');
  assert.equal(calls,4);
  assert.equal((await req(source,b,'DELETE')).status,404);
  const note={title:'Private',fileId:f.id,body:'abc'};
  assert.equal((await req('/api/notes',b,'POST',note)).status,404);
  const id=(await (await req('/api/notes',a,'POST',note)).json()).id;
  assert.ok(id);
  assert.equal((await req('/api/notes/'+id,b,'DELETE')).status,404);
  assert.equal((await library(b)).notes.length,0);
  const state=new URL((await req('/api/google/start',a)).headers.get('location')).searchParams.get('state');
  const cb='/oauth/google/callback?state='+state+'&code=sample';
  assert.equal((await req(cb,b)).status,403);
  assert.equal((await req(cb,a)).status,303);
  assert.equal((await req(cb,a)).status,403);
  assert.equal((await (await req('/api/me',a)).json()).googleConnected,true);
  const a2=await account('a@example.org','login');
  assert.equal((await (await req('/api/me',a2)).json()).googleConnected,false);
  assert.equal((await req('/api/auth/logout',a,'POST')).status,200);
  assert.equal((await req('/api/library',a)).status,401);
  assert.equal((await req(source,a2,'DELETE')).status,200);
  assert.equal((await library(a2)).notes.length,0);
});
