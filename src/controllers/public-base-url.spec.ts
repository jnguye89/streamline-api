import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { publicBaseUrl } from './public-base-url';

function request(headers: Record<string, string>, protocol = 'http'): Request {
  return {
    protocol,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

const config = (url?: string) =>
  ({ get: () => url }) as unknown as ConfigService;

describe('publicBaseUrl', () => {
  it('uses PUBLIC_API_URL when set, without a trailing slash', () => {
    expect(
      publicBaseUrl(config('https://api.skriin.com/'), request({ host: 'x' })),
    ).toBe('https://api.skriin.com');
  });

  it('keeps https from the load balancer, which forwards plain http', () => {
    expect(
      publicBaseUrl(
        config(),
        request({ host: 'api.skriin.com', 'x-forwarded-proto': 'https' }),
      ),
    ).toBe('https://api.skriin.com');
  });

  it('falls back to the request itself without a proxy', () => {
    expect(publicBaseUrl(config(), request({ host: 'localhost:3000' }))).toBe(
      'http://localhost:3000',
    );
  });
});
