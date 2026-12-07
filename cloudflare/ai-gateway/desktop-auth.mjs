export const DESKTOP_ORIGIN = 'https://whataboutit-ai-gateway.whataboutit-collab.workers.dev';

// Register only the gateway-hosted desktop form. The website keeps its original origin policy.
export function desktopAuthPath(request, url) {
  if (url.origin !== DESKTOP_ORIGIN || request.method !== 'POST' ||
      request.headers.get('origin') !== DESKTOP_ORIGIN ||
      request.headers.get('sec-fetch-site') !== 'same-origin') return;
  const paths = new Map([
    ['/desktop/auth/session', '/auth/session'],
    ['/desktop/auth/refresh', '/auth/refresh'],
    ['/desktop/auth/logout', '/auth/logout']
  ]);
  return paths.get(url.pathname);
}

export function desktopSignInPage() {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to What About It Studio</title>
<style>html{color-scheme:dark}body{font:16px/1.5 system-ui;margin:36px auto;max-width:26rem;padding:0 24px;background:#190d18;color:#fff2fa}h1{font-size:23px}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;font:inherit;padding:10px 12px;margin-top:8px;border:1px solid #8e607f;border-radius:8px}button{margin-top:14px;background:#ff3295;color:#210615;font-weight:650;cursor:pointer}</style>
<h1>Sign in to Studio AI</h1><form id="login"><label for="code">Private access code</label><input id="code" type="password" maxlength="256" autocomplete="off" required autofocus><button>Connect to Studio</button></form><p role="status" id="status"></p>
<script nonce="${nonce}">
async function sessionRequest(action, body) {
  const response = await fetch('/desktop/auth/' + action, {method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const data = await response.json();
  return {status:response.status, data};
}
window.studioSession = {
  refresh: () => sessionRequest('refresh', {}),
  logout: () => sessionRequest('logout', {})
};
const form=document.getElementById('login'), field=document.getElementById('code'), status=document.getElementById('status');
form.onsubmit=async event=>{
  event.preventDefault();
  const button=form.querySelector('button');if(button.disabled)return;
  button.disabled=true;status.textContent='Connecting…';
  try {
    const reply=await sessionRequest('session',{access_code:field.value.trim()});field.value='';
    if(reply.status===200 && reply.data.authenticated===true){status.textContent='Connected to Studio.';location.replace('#connected');return}
    status.textContent=reply.status===401?'The access code was rejected.':reply.status===429?'Too many attempts. Wait a minute before trying again.':'Sign-in was denied (HTTP '+reply.status+').';
  } catch {status.textContent='Could not reach Studio AI. Try again.'}
  finally{button.disabled=false}
};
</script></html>`, {headers:{
    'content-type':'text/html; charset=utf-8','cache-control':'no-store',
    'content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    'x-frame-options':'DENY','x-content-type-options':'nosniff','referrer-policy':'no-referrer'
  }});
}
