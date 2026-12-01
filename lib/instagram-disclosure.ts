// The Studio currently publishes static images. Keep the source of generated
// artwork in internal records, independently of the optional platform label.
export function instagramImageMetadata(format: string) {
  return { type: format === 'story' ? 'story' : 'post', shouldShareToFeed: format === 'feed', isAiGenerated: false };
}
