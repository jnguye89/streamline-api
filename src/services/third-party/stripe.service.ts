import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

/**
 * The Stripe client, made from STRIPE_SECRET_KEY (test or live). Without a key the server
 * still starts; only the payment features answer 503.
 */
@Injectable()
export class StripeService {
  private stripe: Stripe | null = null;

  constructor(private readonly config: ConfigService) {}

  get client(): Stripe {
    if (!this.stripe) {
      const key = this.config.get<string>('STRIPE_SECRET_KEY');
      if (!key) {
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: 'payments_not_configured',
          message: 'Payments aren’t set up on this server yet',
        });
      }
      this.stripe = new Stripe(key);
    }
    return this.stripe;
  }
}
