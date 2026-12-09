import test from 'node:test';
import assert from 'node:assert/strict';
import { savePanel, publicPanel } from '../src/services/providers.js';
import { installWizardPlans,catalogue,quote,purchase,processOperation,reconcileOperation,cancelOperation,resolveWizardReview,simpleServiceAction,synchronize } from '../src/services/engine.js';
import { get,put,GB,epoch,list } from '../src/services/common.js';
import { account,adjustWallet } from '../src/services/wallet.js';
class KV {
  map=new Map();
  async get(k){return this.map.get(k)??null;}
  async put(k,v){this.map.set(k,v);}
  async delete(k){this.map.delete(k);}
  async list({prefix=''}){return {keys:[...this.map.keys()].filter(k=>k.startsWith(prefix)).sort().map(name=>({name})),list_complete:true};}
  async batch(writes){for(const w of writes)await this.put(w.key,w.value);}
}
const token='0123456789abcdef0123456789abcdef'; // synthetic test credential, never used against a live endpoint
const prices={per_gb:1300,per_day:200,unlimited_per_day:6000};
async function setup(run){
 const env={BOT_KV:new KV(),VAULT_KEY:'synthetic-test-vault-key-32-characters'}, remote=new Map(), calls=[];
 const state={balance:1e7,mode:'ok',prices:{...prices},userId:123,unlimited:true,seq:0};
 const ok=result=>Response.json({ok:true,error:'',result,http_code:200});
 const err=(status,error)=>Response.json({ok:false,error,result:[],http_code:status},{status});
 const old=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const u=new URL(url);assert.equal(u.hostname,'api.example.com');assert.equal(init.headers.authorization,'Bearer '+token);
  const method=u.pathname.split('/').at(-1),b=init.body?JSON.parse(init.body):Object.fromEntries(u.searchParams);calls.push({method,b});
  const cost=(gig,day)=>Number(gig)*state.prices.per_gb+Number(day)*(Number(gig)===0?state.prices.unlimited_per_day:state.prices.per_day);
  if(method==='me')return ok({user_id:state.userId,balance:state.balance,prices:state.prices,limits:{min_gig:.5,max_gig:10000,min_day:1,max_day:3650,min_add_day:1,min_add_gig:1,unlimited_enabled:state.unlimited}});
  if(method==='price')return ok({price:cost(b.gig,b.day),balance:state.balance});
  if(method==='create'){
    if(state.mode==='reject')return err(402,'You don\'t have enough fund!');
    const name='WIZ'+String(++state.seq).padStart(6,'0'), r={username:name,status:'active',source:'panel',test:false,data_limit:b.gig*GB,used_traffic:0,expire:epoch()+b.day*86400,sub_link:'https://sub.example.com/'+name,links:['vless://'+name],created_at:epoch()};remote.set(name,r);state.balance-=cost(b.gig,b.day);
    if(state.mode==='lost')throw Error('network lost after creation');return ok({service:r});
  }
  const r=remote.get(b.username);if(!r)return err(404,'service not found!');
  if(method==='info')return ok(r);
  if(method==='renew'){r.data_limit=b.gig===0?0:Math.max(0,r.data_limit-r.used_traffic)+b.gig*GB;r.used_traffic=0;r.expire+=b.day*86400;state.balance-=cost(b.gig,b.day);}
  if(method==='upg_size'){r.data_limit+=b.gig*GB;state.balance-=b.gig*state.prices.per_gb;}
  if(method==='upg_time'){r.expire+=b.day*86400;state.balance-=b.day*state.prices.per_day;}
  if(method==='reverse_mode')r.status=b.status;
  if(method==='change_link'){r.sub_link+='-new';r.links=['vless://new'];}
  return ok({service:r});
 };
 try{
  const panel=await savePanel(env,{type:'wizard_xray',url:'https://api.example.com/bot/api/v1/',title:'Wizard test',secret:{token}});
  await env.BOT_KV.put("user:42",JSON.stringify({id:42,firstName:"Test",banned:false}));
  await adjustWallet(env,'42',1000000,'test funding','wizard-test-fund');
  await installWizardPlans(env,panel.id);
  const plan=(await catalogue(env,'42')).find(x=>x.volumeGB===50);
  await run({env,panel,plan,remote,state,calls});
 }finally{globalThis.fetch=old;}
}
async function buy(ctx){const q=await quote(ctx.env,'42',{planId:ctx.plan.id});await purchase(ctx.env,'42',q.id);return q;}
test('end-to-end mocked purchase, repeated confirm, sync, renewal and add-ons',async()=>setup(async c=>{
 const {env,plan,calls,remote,panel}=c;assert(!JSON.stringify(publicPanel(panel)).includes(token));
 assert.equal((await installWizardPlans(env,panel.id)).rows.filter(x=>x.existing).length,7);
 const q=await buy(c);await purchase(env,'42',q.id);assert.equal((await account(env,'42')).held,139000);
 const op=await processOperation(env,q.id);assert.equal(op.status,'done',op.error);await processOperation(env,q.id);assert.equal(calls.filter(x=>x.method==='create').length,1);
 let service=await get(env,'service',op.serviceIds[0]);assert.equal(service.username,'WIZ000001');assert.equal(service.remoteAccount.username,service.username);assert.equal(service.dataLimit,50*GB);assert.equal((await account(env,'42')).balance,861000);assert.equal((await account(env,'42')).held,0);
 remote.get(service.username).used_traffic=20*GB;
 service=await synchronize(env,service.id);assert.equal(service.usedBytes,20*GB);
 const renewal=await quote(env,'42',{planId:plan.id,kind:'renew',serviceId:service.id});await purchase(env,'42',renewal.id);assert.equal((await processOperation(env,renewal.id)).status,'done');service=await get(env,'service',service.id);assert.equal(service.dataLimit,80*GB);assert.equal(service.usedBytes,0);
 for(const [kind,units] of [['volume',5],['time',2]]){const x=await quote(env,'42',{kind,units,serviceId:service.id});await purchase(env,'42',x.id);const result=await processOperation(env,x.id);assert.equal(result.status,'done',result.error);}
 service=await get(env,'service',service.id);assert.equal(service.dataLimit,85*GB);assert.equal((await simpleServiceAction(env,'42',service.id,'disable')).status,'disabled');assert.equal((await simpleServiceAction(env,'42',service.id,'enable')).status,'active');assert((await simpleServiceAction(env,'42',service.id,'revoke')).subscriptionUrl.endsWith('-new'));
}));
test('lost successful create remains held; cannot retry or auto-cancel; explicit evidence binds actual upstream ID once',async()=>setup(async c=>{
 const {env,state,calls}=c;const q=await buy(c);state.mode='lost';const op=await processOperation(env,q.id);assert.equal(op.status,'review');await processOperation(env,q.id);assert.equal(calls.filter(x=>x.method==='create').length,1);assert.equal((await account(env,'42')).held,139000);await assert.rejects(cancelOperation(env,'',q.id,true),/wizard_manual_review_required/);await assert.rejects(reconcileOperation(env,q.id),/wizard_manual_review_required/);
 await assert.rejects(resolveWizardReview(env,q.id,{decision:'applied',username:'WIZ000001',confirm:false,evidence:'verified upstream'}),/wizard_evidence_required/);
 const done=await resolveWizardReview(env,q.id,{decision:'applied',username:'WIZ000001',confirm:true,evidence:'verified upstream wallet and service'});assert.equal(done.status,'done');assert.equal((await account(env,'42')).held,0);assert.equal((await list(env,'service')).length,1);assert.equal(calls.filter(x=>x.method==='create').length,1);
}));
test('known rejection releases wallet; price increase before dispatch releases without buying',async()=>setup(async c=>{
 const {env,state,calls}=c;const q=await buy(c);state.mode='reject';assert.equal((await processOperation(env,q.id)).status,'failed');assert.equal((await account(env,'42')).held,0);assert.equal((await account(env,'42')).balance,1000000);
 state.mode='ok';const q2=await buy(c);state.prices.per_gb=10000;const fail=await processOperation(env,q2.id);assert.equal(fail.status,'failed');assert.equal(fail.error,'wizard_price_below_cost_floor');assert.equal(calls.filter(x=>x.method==='create').length,1);assert.equal((await account(env,'42')).held,0);
}));
test('loss-making discount, multiple purchases and mismatched reseller are blocked',async()=>setup(async c=>{
 const {env,plan,state,panel}=c;await assert.rejects(quote(env,'42',{planId:plan.id,quantity:2}),/wizard_single_purchase_required/);
 const a=await account(env,'42');await put(env,'account','42',{...a,discountPercent:90});await assert.rejects(quote(env,'42',{planId:plan.id}),/wizard_price_below_cost_floor/);
 state.userId=999;await assert.rejects(savePanel(env,{...panel,secret:{token}},panel),/wizard_account_mismatch/);
}));
