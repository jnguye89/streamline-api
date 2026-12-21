import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

/**
 * The API's own address as a phone or Stripe can reach it: PUBLIC_API_URL when set (behind a
 * proxy, or a real phone on the network), else the address this request came in on. Behind a
 * load balancer that ends HTTPS, the app itself only sees http, so the scheme the client used
 * comes from X-Forwarded-Proto; Stripe's live mode refuses http return addresses.
 */
export function publicBaseUrl(config: ConfigService, req: Request): string {
  const configured = config.get<string>('PUBLIC_API_URL');
  if (configured) return configured.replace(/\/+$/, '');
  const forwarded = req.get('x-forwarded-proto')?.split(',')[0].trim();
  const protocol =
    forwarded === 'https' || forwarded === 'http' ? forwarded : req.protocol;
  return `${protocol}://${req.get('host')}`;
}
