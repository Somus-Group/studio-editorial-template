import {saoPauloDateTime, type DailyRole} from './publication-policy';
import type {RecordItem} from './store';

export const feedTopics = {
  mensuracao: {family:'mensuracao', label:'Mensuração comercial', angle:'Origem dos contatos, propostas e projetos fechados.', service:'crm'},
  proposta: {family:'relacionamento', label:'Propostas e decisão', angle:'Escopo, etapas, próximo passo e objeções reais.', service:'estrategia'},
  prova: {family:'prova', label:'Cases e aprendizados', angle:'O contexto de um caso, o que mudou e o resultado documentado.', service:''},
  marca: {family:'posicionamento', label:'Posicionamento', angle:'Diferenciais do escritório, perfil de cliente e critérios de escolha.', service:'estrategia'},
  operacao: {family:'operacao', label:'Bastidores e operação', angle:'Briefing, aprovações, responsabilidades e passagem de informações.', service:'estrategia'},
  trafego: {family:'aquisicao', label:'Aquisição', angle:'Região atendida, dependência de indicações e momento de anunciar.', service:'trafego'},
  conteudo: {family:'comunicacao', label:'Conteúdo e planejamento', angle:'Portfólio, critérios de pauta e prioridades de comunicação.', service:'conteudo'},
  estrategia: {family:'comunicacao', label:'Planejamento de comunicação', angle:'Objetivos, calendário e prioridades de conteúdo e anúncios.', service:'estrategia'},
  ia: {family:'atendimento', label:'Primeiro atendimento', angle:'Dúvidas iniciais, triagem e passagem para a equipe humana.', service:'ia'},
  crm: {family:'relacionamento', label:'Acompanhamento comercial', angle:'Histórico de conversas e retorno depois da proposta.', service:'crm'},
  arquitetura: {family:'repertorio', label:'Repertório de arquitetura', angle:'Luz, materiais, espaço e autoria para os respiros.', service:''},
} as const;

export const feedTopicIds = Object.keys(feedTopics) as (keyof typeof feedTopics)[];
type FeedTopic = keyof typeof feedTopics;

export function isFeedTopic(value: string): value is FeedTopic {
  return Object.hasOwn(feedTopics, value);
}

export function knownFeedTopic(post?: RecordItem) {
  if (!post || post.data.memberId) return '';
  return post.data.daily?.topic || post.data.service || (post.data.purpose === 'institucional' ? 'marca' : post.data.purpose === 'repertorio' ? 'arquitetura' : '');
}

type TopicSlot = {id:string; date:string; role:DailyRole; at:string; avoidTopics:string[]};

export function topicPlan(slot: TopicSlot, rows: RecordItem[]) {
  const date = Date.parse(`${slot.date}T12:00:00Z`);
  const excludedTopics = new Set(slot.avoidTopics);
  const lastByFamily = new Map<string,number>();
  for (const row of rows) {
    if (row.kind !== 'post' || row.id === slot.id || row.data.format !== 'feed') continue;
    const published = ['scheduled','sending','published'].includes(row.data.status);
    if (!published && !(row.data.daily && ['draft','ready'].includes(row.data.status))) continue;
    const at = Date.parse(row.data.buffer?.dueAt || row.data.plannedAt);
    const topic = knownFeedTopic(row);
    if (!Number.isFinite(at) || !isFeedTopic(topic)) continue;
    const family = feedTopics[topic].family;
    if (at < Date.parse(slot.at)) lastByFamily.set(family, Math.max(at, lastByFamily.get(family) || 0));
    const dateTime = saoPauloDateTime(new Date(at));
    const dayDistance = Math.abs(Date.parse(`${dateTime.slice(0,10)}T12:00:00Z`) - date) / 86_400_000;
    const hook = row.data.daily?.role === 'gancho' || (!row.data.daily?.role && dateTime.slice(11) >= '17:00' && (row.data.purpose === 'comercial' || !!row.data.service));
    if (dayDistance === 0 || (slot.role === 'gancho' && hook && dayDistance <= 2)) excludedTopics.add(topic);
  }
  const excludedFamilies = new Set([...excludedTopics].filter(isFeedTopic).map(topic=>feedTopics[topic].family));
  const available = feedTopicIds.filter(topic=>!excludedFamilies.has(feedTopics[topic].family) && (slot.role === 'respiro' || topic !== 'arquitetura'));
  const seenFamilies = new Set<string>();
  const recommended = available.sort((a,b)=>(lastByFamily.get(feedTopics[a].family)||0)-(lastByFamily.get(feedTopics[b].family)||0)).filter(topic=>{
    const family = feedTopics[topic].family;
    if (seenFamilies.has(family)) return false;
    seenFamilies.add(family);
    return true;
  }).slice(0,4);
  return {avoidTopics:feedTopicIds.filter(topic=>excludedFamilies.has(feedTopics[topic].family)), recommendedTopics:recommended.map(id=>({id,...feedTopics[id]}))};
}
