import {hostFetch as fetch} from '../network/context.ts'
import {randomBytes,randomUUID,createHash,createPublicKey,verify} from 'node:crypto'
import {createServer,type Server,type ServerResponse} from 'node:http'
import {existsSync,mkdirSync,readFileSync,readdirSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {atomicPrivateFile} from '../managed-config.ts'
import {ApiNetworkFailure} from './api-failure.ts'
const issuer='https://auth.openai.com',resource='https://api.openai.com/v1'
const scopes='openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const locks=new Map<string,Promise<string>>()
const epochs=new Map<string,number>(),signingOut=new Set<string>()
interface Account {client_id:string;subject:string;email?:string;access_token?:string;refresh_token?:string;id_token?:string;expires_at?:number;scopes:string[]}
type Stage='callback'|'exchange'|'identity'|'metadata'|'keys'|'verify'|'save'
class AuthorizationHttpError extends Error {
 constructor(readonly status:number){super('Subscription authorization HTTP '+status)}
}
interface Attempt {stage:Stage;httpStatus?:number;account:string;state:string;nonce:string;verifier:string;redirect:string;client:string;server:Server;timer:ReturnType<typeof setTimeout>;status:'pending'|'exchanging'|'completed'|'failed';error?:string}

// The opener is deliberately detached. Only the local status endpoint confirms a login.
function loginResult(res:ServerResponse,ok:boolean){
 const nonce=randomBytes(16).toString('base64')
 const title=ok?'ChatGPT 登录成功':'ChatGPT 登录未完成'
 res.writeHead(ok?200:400,{
  'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`,
 })
 res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${title} · Roppo</title><style nonce="${nonce}">body{font:16px system-ui;text-align:center;margin:25vh 1rem;color-scheme:light dark}h1{font-size:22px}</style>
 <h1>${title}</h1><p>${ok?'可以关闭此页，返回 Roppo 选择模型。':'请返回 Roppo 查看原因并重试。'}</p>
 ${ok?`<script nonce="${nonce}">window.close()</script>`:''}</html>`)
}
/** Official public-client OAuth. Credentials never enter revisioned settings or status. */
export class SubscriptionAccounts {
 private directory:string
 private attempts=new Map<string,Attempt>()
 constructor(stateDir:string,private request:typeof fetch=fetch){this.directory=join(stateDir,'subscription-accounts')}
 private file(account:string){if(!/^[a-z][a-z0-9_-]{0,63}$/.test(account))throw Error('Invalid account name');return join(this.directory,account+'.json')}
 private read(account:string):Account|undefined{const path=this.file(account);return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):undefined}
 private write(account:string,value:Account){mkdirSync(this.directory,{recursive:true,mode:0o700});atomicPrivateFile(this.file(account),JSON.stringify(value)+'\n')}
 signedInSubject(account:string){const a=this.read(account);return a?.access_token?a.subject:undefined}
 list(options?:{withActivity?:boolean}){
  if(!existsSync(this.directory))return []
  return readdirSync(this.directory).filter(f=>f.endsWith('.json')).map(f=>{
   const id=f.slice(0,-5),a=this.read(id)!
   // The picker can distinguish old grants without adding timestamps to connection fingerprints.
   return {id,email:a.email,subject:a.subject,signedIn:!!a.access_token,expiresAt:a.expires_at,usage:'unknown',
    ...(options?.withActivity?{updatedAt:statSync(this.file(id)).mtimeMs}:{})}
  })
 }
 private async json(url:string,init:RequestInit={}){
  const signal=AbortSignal.timeout(20000)
  try{
   const response=await this.request(url,{...init,redirect:'error',signal})
   if(!response.ok){void response.body?.cancel().catch(()=>{});throw new AuthorizationHttpError(response.status)}
   return await response.json()
  }catch(error){
   // A token exchange may have rotated a credential before the connection failed.
   const scope=init.method==='POST' ? 'inference' : 'turn'
   if(signal.aborted || error instanceof Error && error.name==='TimeoutError')throw new ApiNetworkFailure('connection_timeout',scope)
   if(error instanceof TypeError)throw new ApiNetworkFailure('connection_network_failed',scope)
   throw error
  }
 }
 async begin(account:string){
  const accountPath=this.file(account),epoch=epochs.get(accountPath)??0
  if(signingOut.has(accountPath))throw Error('Sign-out is in progress')
  if([...this.attempts.values()].some(a=>a.account===account&&['pending','exchanging'].includes(a.status)))throw Error('Sign-in already pending for this account')
  const saved=this.read(account),hostFile=join(this.directory,'host-id')
  mkdirSync(this.directory,{recursive:true,mode:0o700})
  if(!existsSync(hostFile))atomicPrivateFile(hostFile,'urn:uuid:'+randomUUID())
  const state=randomBytes(32).toString('base64url'),nonce=randomBytes(32).toString('base64url'),verifier=randomBytes(32).toString('base64url')
  const server=createServer((req,res)=>{void (async()=>{
   const url=new URL(req.url??'/',attempt.redirect)
   if(url.pathname!=='/auth/callback'){res.writeHead(404);res.end();return}
   if(url.searchParams.get('state')!==state||attempt.status!=='pending'){res.writeHead(400);res.end('Invalid sign-in attempt');return}
   try{
    attempt.status='exchanging' // consume callback before any network operation
    if(url.searchParams.has('error'))throw Error('Authorization declined; no credentials changed')
    const client=url.searchParams.get('client_id')??saved?.client_id
    if(!client||client==='dynamic_agent_client'||saved&&client!==saved.client_id)throw Error('Invalid issued client ID')
    const code=url.searchParams.get('code');if(!code)throw Error('Missing authorization code')
    attempt.stage='exchange'
    const tokens=await this.token({grant_type:'authorization_code',client_id:client,code,code_verifier:verifier,redirect_uri:attempt.redirect,resource})
    attempt.stage='identity'
    const claims=await this.identity(tokens.id_token,client,nonce,stage=>{attempt.stage=stage})
    if(saved&&claims.sub!==saved.subject)throw Error('Signed-in identity does not match the selected account')
    if((epochs.get(accountPath)??0)!==epoch||attempt.status!=='exchanging')throw Error('Sign-in was cancelled')
    attempt.stage='save'
    this.write(account,this.record(tokens,{client_id:client,subject:claims.sub,email:claims.email,scopes:[]}))
    attempt.status='completed';loginResult(res,true)
   }catch(error){
    // Never report an upstream body, callback URL, token, or low-level proxy error.
    attempt.status='failed'
    if(error instanceof AuthorizationHttpError){attempt.httpStatus=error.status;attempt.error='http_error'}
    else if(error instanceof ApiNetworkFailure)attempt.error=error.code
    else if(url.searchParams.has('error'))attempt.error='authorization_declined'
    else if(error instanceof Error && error.message==='ChatGPT plan inference permission was not granted')attempt.error='scope_missing'
    else attempt.error??='authorization_failed'
    loginResult(res,false)}
   finally{clearTimeout(attempt.timer);server.close()}
  })().catch(()=>{res.writeHead(500);res.end();server.close()})})
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const redirect='http://127.0.0.1:'+(server.address() as any).port+'/auth/callback'
  const attempt:Attempt={stage:'callback',account,state,nonce,verifier,redirect,client:saved?.client_id??'dynamic_agent_client',server,status:'pending',timer:setTimeout(()=>{attempt.status='failed';attempt.error='Sign-in expired';server.close()},600000)}
  attempt.timer.unref();this.attempts.set(state,attempt)
  // Keep terminal status long enough for a suspended settings tab to return.
  setTimeout(()=>this.attempts.delete(state),12*60_000).unref()
  const query=new URLSearchParams({client_id:attempt.client,ext_agent_host_id:readFileSync(hostFile,'utf8'),response_type:'code',redirect_uri:redirect,scope:scopes,resource,state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),...(!saved?{agent_name_hint:'Roppo'}:{})})
  return {attempt:state,url:issuer+'/api/accounts/authorize?'+query,expiresIn:600}
 }
 status(id:string){const a=this.attempts.get(id);if(!a)throw Error('Unknown sign-in attempt');return {account:a.account,status:a.status,stage:a.stage,error:a.error,httpStatus:a.httpStatus}}
 cancel(id:string){
  const a=this.attempts.get(id)
  if(!a||a.status==='completed'||a.status==='failed')return {cancelled:false}
  a.status='failed';a.error='Sign-in cancelled'
  clearTimeout(a.timer);a.server.close()
  return {cancelled:true}
 }
 private token(values:Record<string,string>){return this.json(issuer+'/api/accounts/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(values)})}
 private async identity(token:string,client:string,nonce?:string,stage?:(value:Stage)=>void){
  if(typeof token!=='string')throw Error('Missing identity token')
  const parts=token.split('.');if(parts.length!==3)throw Error('Invalid identity token')
  const header=JSON.parse(Buffer.from(parts[0]!,'base64url').toString()),claims=JSON.parse(Buffer.from(parts[1]!,'base64url').toString())
  stage?.('metadata')
  const metadata=await this.json(issuer+'/.well-known/openid-configuration')
  if(metadata.issuer!==issuer||new URL(metadata.jwks_uri).origin!==issuer)throw Error('Unexpected identity issuer')
  stage?.('keys')
  const keys=await this.json(metadata.jwks_uri),key=keys.keys?.find((k:any)=>k.kid===header.kid&&k.kty==='RSA')
  stage?.('verify')
  if(header.alg!=='RS256'||!key||!verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key,format:'jwk'}),Buffer.from(parts[2]!,'base64url')))throw Error('Invalid identity signature')
  if(claims.iss!==issuer||!(Array.isArray(claims.aud)?claims.aud.includes(client):claims.aud===client)||Array.isArray(claims.aud)&&claims.aud.length>1&&claims.azp!==client||!Number.isFinite(claims.exp)||claims.exp<=Date.now()/1000||nonce!==undefined&&claims.nonce!==nonce||typeof claims.sub!=='string'||!claims.sub)throw Error('Invalid identity claims')
  return claims
 }
 private record(tokens:any,previous:Account):Account{
  const granted=typeof tokens.scope==='string'?tokens.scope.split(' '):previous.scopes
  if(!granted.includes('chatgpt.tokens.use.direct')||!granted.includes('resource.invoke'))throw Error('ChatGPT plan inference permission was not granted')
  if(typeof tokens.access_token!=='string'||!tokens.access_token||!Number.isFinite(tokens.expires_in)||tokens.expires_in<=0||String(tokens.token_type).toLowerCase()!=='bearer')throw Error('Invalid OAuth token response')
  return {...previous,access_token:tokens.access_token,refresh_token:tokens.refresh_token??previous.refresh_token,id_token:tokens.id_token??previous.id_token,expires_at:Date.now()+tokens.expires_in*1000,scopes:granted}
 }
 async credential(account:string):Promise<string>{
  const key=this.file(account),epoch=epochs.get(key)??0,pending=locks.get(key);if(signingOut.has(key))throw Error('Subscription sign-out is in progress');if(pending)return pending
  const work=(async()=>{const a=this.read(account);if(!a?.access_token)throw Error('Subscription sign-in required')
   if(a.expires_at&&a.expires_at>Date.now()+60000)return a.access_token
   if(!a.refresh_token)throw Error('Subscription sign-in expired')
   const tokens=await this.token({grant_type:'refresh_token',client_id:a.client_id,refresh_token:a.refresh_token,resource})
   if(tokens.id_token){const identity=await this.identity(tokens.id_token,a.client_id);if(identity.sub!==a.subject)throw Error('Refreshed account identity changed')}
   const next=this.record(tokens,a);if((epochs.get(key)??0)!==epoch)throw Error('Subscription session changed');this.write(account,next);return next.access_token!
  })();locks.set(key,work)
  try{return await work}finally{if(locks.get(key)===work)locks.delete(key)}
 }
 async logout(account:string){
  const key=this.file(account);signingOut.add(key);epochs.set(key,(epochs.get(key)??0)+1)
  try{
  for(const a of this.attempts.values())if(a.account===account&&['pending','exchanging'].includes(a.status)){a.status='failed';a.error='Signed out';clearTimeout(a.timer);a.server.close()}
  await locks.get(this.file(account))?.catch(()=>{})
  const a=this.read(account);if(!a)return {signedOut:true,revoked:false}
  let revoked=false
  try{if(a.refresh_token){const metadata=await this.json(issuer+'/.well-known/openid-configuration');if(new URL(metadata.revocation_endpoint).origin!==issuer)throw Error('Unexpected revocation endpoint');const r=await this.request(metadata.revocation_endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:a.refresh_token,token_type_hint:'refresh_token',client_id:a.client_id}),signal:AbortSignal.timeout(20000),redirect:'error'});revoked=r.ok}}catch{}
  const {access_token,refresh_token,id_token,expires_at,...identity}=a;this.write(account,identity)
  return {signedOut:true,revoked}
  }finally{signingOut.delete(key)}
 }
 async models(account:string){return this.json(resource+'/models',{headers:{authorization:'Bearer '+await this.credential(account)}})}
 close(){for(const a of this.attempts.values()){if(['pending','exchanging'].includes(a.status)){a.status='failed';a.error='Host stopped'}clearTimeout(a.timer);a.server.close()}}
}
