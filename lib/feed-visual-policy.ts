import {env} from 'cloudflare:workers';
import {studioOrigin} from './runtime-policy';

export function monogramUrl() {
  return Number.isFinite(Date.parse(env.STUDIO_SIGNATURE_START || '')) ? `${studioOrigin()}/monogram.svg` : null;
}

export const sceneFamilies = [
  'grafico-editorial', 'aerea-urbana', 'natureza', 'vista-superior',
  'material-detalhe', 'interior-amplo', 'arquitetura-exterior', 'bastidor', 'luz-abstrata',
] as const;

export function feedSignature(at: string) {
  const firstSignedHook = Date.parse(env.STUDIO_SIGNATURE_START || '');
  const elapsed = Date.parse(at) - firstSignedHook;
  return elapsed >= 0 && elapsed % (5 * 86_400_000) === 0 ? 'monograma' : 'sem assinatura';
}
