// Remove standalone production credits without changing service descriptions.
const productionCredit = /^(?:imagem|cena|estudo visual|visualiza[çc][aã]o|foto(?:grafia)?)\b[^.!?\n]*(?:gerad[ao]|criad[ao]|produzid[ao])\s+(?:com|por)\s+(?:IA|intelig[êe]ncia artificial)\b[^.!?\n]*[.!?]?$/iu;

export function cleanCaption(caption: string) {
  return caption.split('\n').filter(line => !productionCredit.test(line.trim()))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
