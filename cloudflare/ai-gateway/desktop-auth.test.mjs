import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import worker from './index.mjs';
import { DESKTOP_ORIGIN } from './desktop-auth.mjs';

const webOrigin = 'https://ai.whataboutitpod.com';
const accessCode = 'synthetic-portal-test';
function fixture() {
  const records = new Map();
  const grant = {id:'fixture',enabled:true,expires_at:Math.floor(Date.now()/1000)+86400,
    code_sha256:createHash('sha256').update(accessCode).digest('hex')};
  const env = {GATEWAY_SESSION_SECRET:'local-test-only',GATEWAY_ACCESS_GRANTS:JSON.stringify([grant]),DB:{
    prepare(sql) {return {bind(...args) {return {
      async first() {
        if(sql.startsWith('INSERT INTO gateway_rate')) return {n:1};
        if(sql.startsWith('SELECT grant_id FROM gateway_revoked')) return null;
        if(sql.startsWith('SELECT grant_id,expires_at')) return records.get(args[0]) ?? null;
        throw Error('Unexpected query');
      },
      async run() {
        if(sql.startsWith('INSERT INTO gateway_sessions')) records.set(args[0],{grant_id:args[1],expires_at:args[3]});
        else if(sql.startsWith('UPDATE gateway_sessions')) records.delete(args[0]);
        else throw Error('Unexpected write');
      }
    }}}}
  }};
  function post(path,origin,body={},cookie,site='same-origin'){
    const headers={'content-type':'application/json','sec-fetch-site':site};
    if(origin) headers.origin=origin;
    if(cookie) headers.cookie=cookie;
    return worker.fetch(new Request(DESKTOP_ORIGIN+path,{method:'POST',headers,body:JSON.stringify(body)}),env);
  }
  return {post,env,records};
}
test('desktop first-party form logs in, renews and revokes the scoped session',async()=>{
  const {post,env}=fixture();
  const page=await worker.fetch(new Request(DESKTOP_ORIGIN+'/desktop/sign-in'),env);
  assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const login=await post('/desktop/auth/session',DESKTOP_ORIGIN,{access_code:accessCode});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly/);assert.match(cookie,/Max-Age=/);
  const saved=cookie.split(';')[0];
  const renewed=await post('/desktop/auth/refresh',DESKTOP_ORIGIN,{},saved);
  assert.equal(renewed.status,200);assert.ok((await renewed.json()).access_token);
  assert.equal((await post('/desktop/auth/logout',DESKTOP_ORIGIN,{},saved)).status,200);
  assert.equal((await post('/desktop/auth/refresh',DESKTOP_ORIGIN,{},saved)).status,401);
});
test('desktop and website sign-in retain separate origin checks',async()=>{
  const {post,records}=fixture();
  for(const [path,origin,site] of [
    ['/desktop/auth/session',undefined,'none'],['/desktop/auth/session',webOrigin,'cross-site'],
    ['/desktop/auth/session',DESKTOP_ORIGIN,'cross-site'],['/auth/session',DESKTOP_ORIGIN,'same-origin'],
    ['/auth/session',undefined,'none']
  ]) assert.ok((await post(path,origin,{access_code:accessCode},undefined,site)).status>=400);
  assert.equal(records.size,0);
  assert.equal((await post('/desktop/auth/session',DESKTOP_ORIGIN,{access_code:'invalid'})).status,401);
  assert.equal((await post('/auth/session',webOrigin,{access_code:accessCode})).status,200);
});
