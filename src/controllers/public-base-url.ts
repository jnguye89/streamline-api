import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

/**
 * The API's own address as a phone or Stripe can reach it: PUBLIC_API_URL when set (behind a
 * proxy, or a real phone on the network), else the address this request came in on.
 */
export function publicBaseUrl(config: ConfigService, req: Request): string {
  const configured = config.get<string>('PUBLIC_API_URL');
  if (configured) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
