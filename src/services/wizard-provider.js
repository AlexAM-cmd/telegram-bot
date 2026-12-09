// Wizard Xray wholesale API v1. All paid operations use POST, never blind retries.
import { fetchLimited, RemoteError, assert, GB, epoch } from './common.js';
export const WIZARD = 'wizard_xray';
const validId = x => typeof x === 'string' && /^[A-Z0-9]{9}$/.test(x);
const fail = (code, uncertain = false) => { throw new RemoteError(code, { uncertain }); };
export function wizardService(s, username) {
  assert(s && validId(s.username) && (!username || s.username === username), 'wizard_invalid_service', 502);
  assert(['active','disabled','limited','expired','on_hold'].includes(s.status) && ['panel','cache'].includes(s.source), 'wizard_invalid_service', 502);
  assert([s.data_limit,s.used_traffic,s.expire].every(n=>Number.isSafeInteger(n)&&n>=0), 'wizard_invalid_service', 502);
  assert(s.expire > 0, 'wizard_invalid_expiry', 502);
  assert(typeof s.sub_link === 'string' && /^https:\/\//i.test(s.sub_link), 'wizard_invalid_subscription', 502);
  assert(Array.isArray(s.links) && s.links.every(x=>typeof x==='string'), 'wizard_invalid_links', 502);
  return { username:s.username, remoteId:s.username, dataLimit:s.data_limit, usedBytes:s.used_traffic, expiresAt:s.expire, status:s.status, subscriptionUrl:s.sub_link, configs:s.links, raw:s };
}
export function wizardDesired(remote, kind, plan, units, now=epoch()) {
  assert(remote.raw?.source==='panel', 'wizard_live_info_required');
  const base=Math.max(now,remote.expiresAt), cap=remote.dataLimit;
  if(kind==='volume') { assert(cap>0,'unlimited_volume_service'); return {dataLimit:cap+units*GB,expiresAt:remote.expiresAt}; }
  if(kind==='time') return {dataLimit:cap,expiresAt:base+units*86400};
  assert(kind==='renew','invalid_service_action');
  const newCap=Math.round(plan.volumeGB*GB), fresh=remote.raw.test===true || (cap>0 && newCap===0);
  return {dataLimit:newCap===0?0:newCap+(fresh||cap===0?0:Math.max(0,cap-remote.usedBytes)),expiresAt:(fresh?now:base)+plan.days*86400};
}
export function wizardPreset(account) {
  const prices=account.prices, limits=account.limits;
  assert(prices && limits && [prices.per_gb,prices.per_day].every(n=>Number.isFinite(n)&&n>=0), 'wizard_invalid_tariffs');
  const rows=[[10,49000],[20,79000],[50,139000],[60,169000],[80,219000],[100,269000]];
  const days=30;
  assert(days>=limits.min_day && days<=limits.max_day,'wizard_30_days_unavailable');
  const make=(gb,base,cost)=>({volumeGB:gb,days,price:Math.max(base,Math.ceil(cost*1.6/1000)*1000),cost,extraGB:Math.max(2500,Math.ceil(prices.per_gb*1.6/100)*100),extraDay:Math.max(500,Math.ceil((gb===0?prices.unlimited_per_day:prices.per_day)*1.6/100)*100)});
  const plans=rows.filter(([gb])=>gb>=limits.min_gig&&gb<=limits.max_gig).map(([gb,base])=>make(gb,base,gb*prices.per_gb+days*prices.per_day));
  if(limits.unlimited_enabled===true && Number.isFinite(prices.unlimited_per_day) && prices.unlimited_per_day>0) plans.push(make(0,299000,days*prices.unlimited_per_day));
  return plans;
}
export class WizardProvider {
  constructor(panel,secret) { this.panel=panel; this.secret=secret; }
  async call(method, params, read=false) {
    const query=read&&params?"?"+new URLSearchParams(params).toString():"";
    const response=await fetchLimited(this.panel.url.replace(/\/$/,"")+'/'+method+query,{method:read?'GET':'POST',headers:{accept:'application/json',authorization:'Bearer '+this.secret.token,...(read?{}:{'content-type':'application/json'})},...(read?{}:{body:JSON.stringify(params||{})})},2*1024*1024,60000);
    const d=response.data;
    if(!d || typeof d.ok!=='boolean' || d.http_code!==response.status) fail('wizard_invalid_response',!read);
    if(!response.ok || !d.ok) {
      const known = [400,402,403,404,409].includes(response.status) && d.ok===false;
      const error = new RemoteError(response.status===402?'wizard_insufficient_balance':response.status===409?'wizard_busy':`wizard_http_${response.status}`,{remoteStatus:known?response.status:0,uncertain:!read&&!known});
      error.serviceMissing = response.status===404 && d.error==='service not found!'; throw error;
    }
    if(d.error!=='' || !Object.hasOwn(d,'result')) fail('wizard_invalid_response',!read);
    return d.result;
  }
  async account(){ const a=await this.call('me',undefined,true); assert(a && /^[1-9]\d*$/.test(String(a.user_id)) && a.prices && a.limits && Number.isFinite(a.balance)&&a.balance>=0,'wizard_invalid_account',502); assert(!this.panel.wizardAccountId || String(a.user_id)===this.panel.wizardAccountId,'wizard_account_mismatch',502); return a; }
  async health(){
    const start=Date.now(), data=await this.account(), status=await this.call('status',undefined,true);
    assert(status?.system==='connected','wizard_upstream_disconnected',502);
    return {ok:true,ms:Date.now()-start,at:Date.now(),data};
  }
  async resources(){return this.call('get_hosts',undefined,true);}
  async get(a){
    assert(validId(a.username),'wizard_invalid_username');
    try{return wizardService(await this.call('info',{username:a.username},true),a.username);}catch(e){
      // Only a confirmed service-not-found response is absence; authentication failures are not absence.
      if(e.remoteStatus===404 && e.serviceMissing) return null; throw e;
    }
  }
  async create(a){
    assert(!a.firstUse && a.durationDays>0,'wizard_finite_duration_required');
    const r=wizardService((await this.call('create',{test:0,gig:a.volumeGB ?? a.dataLimit/GB,day:a.durationDays}))?.service);
    assert(r.raw.source==='panel' && r.dataLimit===a.dataLimit,'wizard_create_result_mismatch',502);
    return r;
  }
  async mutate(a,kind,plan,units){
    assert(validId(a.username),'wizard_invalid_username');
    const method={renew:'renew',volume:'upg_size',time:'upg_time'}[kind];assert(method,'invalid_service_action');
    const params=kind==='renew'?{gig:plan.volumeGB,day:plan.days}:kind==='volume'?{gig:units}:{day:units};
    const r=wizardService((await this.call(method,{username:a.username,...params}))?.service,a.username);
    assert(r.raw.source==='panel','wizard_live_info_required',502); return r;
  }
  async toggle(a,enabled){
    assert(validId(a.username),'wizard_invalid_username');
    const target=enabled?'active':'disabled';
    const r=wizardService((await this.call('reverse_mode',{username:a.username,status:target}))?.service,a.username);
    assert(r.raw.source==='panel' && r.status===target,'wizard_toggle_unconfirmed',502); return r;
  }
  async revoke(a){
    assert(validId(a.username),'wizard_invalid_username');
    const r=wizardService((await this.call('change_link',{username:a.username}))?.service,a.username);
    assert(r.raw.source==='panel','wizard_live_info_required',502); return r;
  }
  async remove(a){assert(validId(a.username),'wizard_invalid_username');return this.call('delsv',{username:a.username});}
  async cost(kind,plan,units,remote){
    const a=await this.account(), p=a.prices, l=a.limits;
    assert([p.per_gb,p.per_day].every(n=>Number.isFinite(n)&&n>=0),'wizard_invalid_tariffs');
    const unlimited = kind==='time'?remote?.dataLimit===0:plan.volumeGB===0;
    if(unlimited && kind!=='volume') assert(l.unlimited_enabled===true&&Number.isFinite(p.unlimited_per_day)&&p.unlimited_per_day>0,'wizard_unlimited_unavailable');
    let cost;
    if(kind==='volume'){assert(remote?.dataLimit>0 && units>=l.min_add_gig && units<=l.max_gig,'wizard_invalid_upgrade');cost=units*p.per_gb;}
    else if(kind==='time'){assert(units>=l.min_add_day && units<=l.max_day,'wizard_invalid_upgrade');cost=units*(unlimited?p.unlimited_per_day:p.per_day);}
    else {assert(['buy','renew'].includes(kind),'wizard_trial_unsupported');assert(plan.days>=l.min_day&&plan.days<=l.max_day&&(unlimited||(plan.volumeGB>=l.min_gig&&plan.volumeGB<=l.max_gig)),'wizard_plan_outside_limits');cost=plan.days*(unlimited?p.unlimited_per_day:p.per_day)+(unlimited?0:plan.volumeGB*p.per_gb);}
    assert(Number.isFinite(cost)&&cost>=0,'wizard_invalid_tariffs');
    if(kind==='buy'||kind==='renew') {
      const q=await this.call('price',{gig:plan.volumeGB,day:plan.days},true);
      assert(q && Number.isFinite(q.price) && q.price>=0 && Number.isFinite(q.balance) && q.balance>=0,'wizard_invalid_quote',502);
      return {cost:Math.ceil(Math.max(cost,q.price)),balance:Math.min(a.balance,q.balance)};
    }
    return {cost:Math.ceil(cost),balance:a.balance};
  }
}
