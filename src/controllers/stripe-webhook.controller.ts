import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import Stripe from 'stripe';

import { Public } from 'src/auth/public.decorator';
import { SubscriptionsService } from 'src/services/subscriptions.service';
import { StripeService } from 'src/services/third-party/stripe.service';

/** Requests whose raw bytes main.ts keeps, for the signature check. */
export const STRIPE_WEBHOOK_PATH = '/stripe/webhook';

/**
 * Stripe telling skriin what happened (a payment, a renewal, a cancellation). Anyone can call
 * this address, so nothing is believed without Stripe's signature (STRIPE_WEBHOOK_SECRET).
 * A failure answers 500, and Stripe tries again for days.
 */
@Controller('stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly subscriptions: SubscriptionsService,
    private readonly config: ConfigService,
  ) {}

  @Post('webhook')
  @Public()
  @HttpCode(200)
  async webhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('stripe-signature') signature?: string,
  ) {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!secret)
      throw new ServiceUnavailableException('Webhooks aren’t set up');
    if (!signature || !req.rawBody) throw new BadRequestException('Not signed');

    let event: Stripe.Event;
    try {
      event = this.stripe.client.webhooks.constructEvent(
        req.rawBody,
        signature,
        secret,
      );
    } catch {
      throw new BadRequestException('Bad signature');
    }

    try {
      await this.subscriptions.handleEvent(event);
    } catch (e) {
      this.logger.error(
        `Handling ${event.type} ${event.id} failed`,
        e as Error,
      );
      throw e;
    }
    return { received: true };
  }
}
