import { env } from 'cloudflare:workers';
import { db, get, save, Problem } from './store';
import {bufferQueueTarget, dailyCadence} from './publication-policy';

import {automationEnabled, bufferPublicationEnabled} from './runtime-policy';

const connectionId = 'integration-buffer';
const encoder = new TextEncoder();
async function encryptionKey() {
  const key = env.INTEGRATION_ENCRYPTION_KEY;
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new Problem('Armazenamento seguro da integração ainda não configurado.', 503);
  return crypto.subtle.importKey('raw', Uint8Array.from(key.match(/../g)!, x => parseInt(x,16)), 'AES-GCM', false, ['encrypt','decrypt']);
}
async function protect(value:string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode('studio-editorial-buffer-v1')}, await encryptionKey(), encoder.encode(value)));
  return JSON.stringify({iv:Array.from(iv),data:Array.from(encrypted)});
}
export async function storedKey() {
  const row = await db().prepare('SELECT encrypted FROM integration_secrets WHERE id=?').bind('buffer').first<{encrypted:string}>();
  if (!row) throw new Problem('Adicione a chave do Buffer para conectar o painel.',409);
  const value=JSON.parse(row.encrypted);
  return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(value.iv),additionalData:encoder.encode('studio-editorial-buffer-v1')},await encryptionKey(),new Uint8Array(value.data)));
}
export async function query(key:string, query:string, variables:Record<string,unknown>={}) {
  let response:Response;
  try { response=await fetch('https://api.buffer.com',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(20000)}); }
  catch { throw new Problem('Não foi possível consultar o Buffer. Tente novamente mais tarde.',502); }
  if (!response.ok) throw new Problem(response.status===401||response.status===403?'O Buffer recusou a chave ou suas permissões.':response.status===429?'Limite temporário da API do Buffer. Aguarde antes de conferir novamente.':'O Buffer está indisponível neste momento.',502);
  const result:any=await response.json();
  if(result.errors?.length) throw new Problem('O Buffer não confirmou a consulta. Confira as permissões da chave e tente novamente.',502);
  return result.data;
}
function configuredProfile() {
  const profile = env.STUDIO_INSTAGRAM_PROFILE?.trim().toLowerCase().replace(/^@/, '');
  return profile && /^[a-z0-9._]{1,30}$/.test(profile) && profile !== 'synky.marketing' ? profile : null;
}

export function assertBufferPublicationEnabled() {
  if (!bufferPublicationEnabled()) throw new Problem('O envio ao Buffer está desativado nesta instalação.', 409);
  if (!configuredProfile()) throw new Problem('Configure o perfil de Instagram da nova operação.', 409);
}

export async function bufferStatus() {
  const profile = configuredProfile();
  const state = (await get(connectionId))?.data;
  const activeState = profile && state?.profile === '@'+profile ? state : {
    provider:'buffer', status:'key_pending', profile:profile ? '@'+profile : null, target:bufferQueueTarget,
    queued:null, cadence:dailyCadence, message:profile
      ? 'Conecte a chave para verificar o perfil e a fila do Buffer.'
      : 'Configure o perfil de Instagram da nova operação antes de conectar o Buffer.',
  };
  return {...activeState, publishingEnabled:bufferPublicationEnabled(), automationActive:automationEnabled() && bufferPublicationEnabled() && activeState.status==='connected'};
}

async function inspect(key:string, profile:string) {
  const data=await query(key,'query { account { organizations { id } } }');
  const organizations=data?.account?.organizations;
  if (!Array.isArray(organizations)) throw new Problem('A API do Buffer não retornou as organizações esperadas.',502);
  const channels:any[]=[];
  for (const org of organizations) {
    const d=await query(key,'query($id: OrganizationId!) { channels(input:{organizationId:$id}) { id name displayName service isDisconnected isQueuePaused } }',{id:org.id});
    if (!Array.isArray(d?.channels)) throw new Problem('Não foi possível confirmar os canais do Buffer.',502);
    channels.push(...d.channels.map((c:any)=>({...c,organizationId:org.id})));
  }
  const matches=channels.filter(c=>c.service==='instagram'&&[c.name,c.displayName].some(v=>typeof v==='string'&&v.toLowerCase().replace(/^@/,'')===profile));
  if (matches.length!==1) return {status:'channel_pending',queued:null,message:matches.length?'Mais de um canal corresponde ao perfil. Confira a organização no Buffer.':`Conecte @${profile} como conta profissional no Buffer e confira novamente.`};
  const channel=matches[0];
  if(channel.isDisconnected)return {status:'disconnected',channelId:channel.id,organizationId:channel.organizationId,queued:null,message:'O Buffer pede para reconectar o Instagram.'};
  const p=await query(key,'query($org: OrganizationId!, $channel: ChannelId!) { posts(first:100,input:{organizationId:$org,filter:{status:[scheduled,sending],channelIds:[$channel]}}) { edges { node { id dueAt status } } pageInfo { hasNextPage } } }',{org:channel.organizationId,channel:channel.id});
  if(!Array.isArray(p?.posts?.edges)||p.posts.pageInfo.hasNextPage)throw new Problem('Não foi possível confirmar toda a fila do Buffer.',502);
  return {status:'connected',channelId:channel.id,organizationId:channel.organizationId,queued:p.posts.edges.length,queuePaused:channel.isQueuePaused,queue:p.posts.edges.map((e:any)=>e.node),message:`API validada e perfil @${profile} localizado no Buffer.`};
}
export async function verifyBuffer(actor:string,keyInput?:string, fresh=false) {
  const profile=configuredProfile();
  if (!profile) throw new Problem('Configure o perfil de Instagram da nova operação antes de conectar o Buffer.', 409);
  const old=await get(connectionId);
  if(!fresh && !keyInput && old?.data.profile==='@'+profile && old.data.checkedAt && Date.now()-Date.parse(old.data.checkedAt)<60000)return old.data;
  const key=keyInput?.trim()||await storedKey();
  if(key.length<20||key.length>1000||/[\s•]/.test(key))throw new Problem('Cole a chave completa do Buffer.');
  const result=await inspect(key, profile);
  if(keyInput){
    const encrypted=await protect(key);
    await db().prepare('INSERT INTO integration_secrets(id,encrypted,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET encrypted=excluded.encrypted,updated_at=excluded.updated_at').bind('buffer',encrypted,new Date().toISOString()).run();
  }
  const state={...result,provider:'buffer',profile:'@'+profile,target:bufferQueueTarget,automationActive:automationEnabled() && bufferPublicationEnabled() && result.status==='connected',keyStored:true,checkedAt:new Date().toISOString(),timezone:'America/Sao_Paulo',cadence:dailyCadence};
  await save(connectionId,'integration',state,old?.version||0,actor,'Conexão do Buffer verificada');
  return state;
}
