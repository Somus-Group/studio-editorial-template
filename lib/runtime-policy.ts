import {env} from 'cloudflare:workers';

export function studioOrigin() {
  const origin = env.STUDIO_ORIGIN?.trim();
  if (origin && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin)) return origin;
  throw new Error('Configure a origem HTTPS desta instalação do Studio.');
}

export function automationEnabled() {
  return env.STUDIO_AUTOMATION_ENABLED === 'true';
}

export function bufferPublicationEnabled() {
  return env.STUDIO_BUFFER_PUBLISH_ENABLED === 'true';
}
