'use client';
import {useState} from 'react';
import {ArrowUpRight,CalendarDays,RefreshCw} from 'lucide-react';
import {dailyCadence} from '@/lib/publication-policy';
export default function BufferConnection({state,posts,onChange}:{state:any;posts:any[];onChange:()=>Promise<void>}){
 const [key,setKey]=useState(''),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function verify(e?:React.FormEvent){e?.preventDefault();setBusy(true);setError('');try{const r=await fetch('/api/buffer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(key?{key}:{})});const d:any=await r.json();if(!r.ok)throw new Error(d.error);setKey('');setEditing(false);await onChange();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function publicationAction(id:string,action:'unschedule'|'clean_captions'){
  setBusy(true);setError('');
  try{const response=await fetch('/api/buffer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,id})});const data:any=await response.json();if(!response.ok||data.reason)throw new Error(data.error||data.reason);if(data.errors?.length)throw new Error(data.errors.map((item:any)=>item.error).join(' · '));if(Array.isArray(data)){const failures=data.filter(item=>item.error);if(failures.length)throw new Error(failures.map(item=>item.id+': '+item.error).join(' · '));}}
  catch(error){setError((error as Error).message);}
  finally{await onChange();setBusy(false);}
 }
 const connected=state?.status==='connected';
 const canPublish=connected && state?.publishingEnabled === true;
 return <section className="panel integration-card"><div className="integration-symbol"><CalendarDays size={30}/></div><span className={'tag '+(connected?'approved':'changes')}>{connected?'API e Instagram verificados':'Conexão do painel pendente'}</span><h2>Buffer Free</h2><p>{state?.message||'Conecte a chave para confirmar o perfil e consultar a fila diretamente no Buffer.'}</p><dl><div><dt>Perfil de destino</dt><dd>{state?.profile||'A configurar'}</dd></div><div><dt>Fila no Buffer</dt><dd>{state?.queued??'A verificar'} · meta de reposição 8</dd></div><div><dt>Cadência</dt><dd>{dailyCadence}</dd></div><div><dt>Envio de artes prontas</dt><dd>{canPublish?'Ativo':'Desativado'}</dd></div><div><dt>Reposição automática</dt><dd>{state?.automationActive?'Ativa':'Desativada'}</dd></div><div><dt>Última conferência</dt><dd>{state?.checkedAt?new Date(state.checkedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'Pendente'}</dd></div></dl>
 {error&&<p role="alert" className="callout">{error}</p>}
 {canPublish&&<button className="secondary" disabled={busy} onClick={()=>void publicationAction('','clean_captions')}>Limpar avisos das legendas pendentes</button>}
 {!state?.profile?null:(!state?.keyStored||editing)?<form onSubmit={verify} className="form-stack"><label>Chave de API do Buffer<input type="password" name="buffer-api-key" autoComplete="off" spellCheck={false} aria-label="Chave de API do Buffer" value={key} onChange={e=>setKey(e.target.value)} required minLength={20} maxLength={1000}/></label><p className="tiny muted">Guardada com criptografia no servidor. A chave não aparece no acervo, nas exportações ou nas ferramentas do assistente.</p><button className="primary" disabled={busy||!key}>{busy?'Validando…':'Conectar Buffer'}</button></form>:<><button className="secondary" disabled={busy} onClick={()=>void verify()}><RefreshCw size={16}/>{busy?'Conferindo…':'Conferir conexão e fila'}</button><button className="subtle" onClick={()=>setEditing(true)}>Atualizar chave</button></>}
 <a className="text-button" href="https://publish.buffer.com/settings/channels" target="_blank" rel="noreferrer">Abrir canais no Buffer <ArrowUpRight size={16}/></a>{canPublish&&posts.some(p=>p.status==='scheduled'&&p.buffer?.id)&&<div className="form-stack spaced"><h3>Agendadas no Buffer</h3>{posts.filter(p=>p.status==='scheduled'&&p.buffer?.id).map(p=><button key={p.id} className="secondary" disabled={busy} onClick={()=>void publicationAction(p.id,'unschedule')}>Desagendar: {p.title}</button>)}</div>}</section>;
}
