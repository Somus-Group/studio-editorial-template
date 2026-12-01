declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    STUDIO_ORIGIN?: string;
    STUDIO_EDITOR_EMAILS?: string;
    STUDIO_ADMIN_EMAIL?: string;
    STUDIO_ADMIN_ACCESS_KEY?: string;
    STUDIO_SESSION_SECRET?: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    STUDIO_AUTOMATION_ENABLED?: string;
    STUDIO_AUTOMATION_TOKEN?: string;
    STUDIO_BUFFER_PUBLISH_ENABLED?: string;
    STUDIO_INSTAGRAM_PROFILE?: string;
    INTEGRATION_ENCRYPTION_KEY?: string;
    STUDIO_SIGNATURE_START?: string;
  }
}
