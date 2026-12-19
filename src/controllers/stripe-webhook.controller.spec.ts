import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

import { SubscriptionsService } from 'src/services/subscriptions.service';
import { StripeService } from 'src/services/third-party/stripe.service';
import { StripeWebhookController } from './stripe-webhook.controller';

const secret = 'whsec_test_secret';
const stripe = new Stripe('sk_test_dummy');

function setup() {
  const subscriptions = { handleEvent: jest.fn().mockResolvedValue(undefined) };
  const controller = new StripeWebhookController(
    { client: stripe } as unknown as StripeService,
    subscriptions as unknown as SubscriptionsService,
    { get: jest.fn(() => secret) } as unknown as ConfigService,
  );
  return { controller, subscriptions };
}

const payload = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'customer.subscription.updated',
  data: { object: { id: 'sub_1' } },
});

function signed(body: string, key = secret) {
  return stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: key,
  });
}

describe('StripeWebhookController', () => {
  it('handles an event Stripe signed', async () => {
    const { controller, subscriptions } = setup();
    await expect(
      controller.webhook(
        { rawBody: Buffer.from(payload) } as never,
        signed(payload),
      ),
    ).resolves.toEqual({ received: true });
    expect(subscriptions.handleEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'evt_1',
        type: 'customer.subscription.updated',
      }),
    );
  });

  it('refuses a signature made with another secret', async () => {
    const { controller, subscriptions } = setup();
    await expect(
      controller.webhook(
        { rawBody: Buffer.from(payload) } as never,
        signed(payload, 'whsec_someone_else'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(subscriptions.handleEvent).not.toHaveBeenCalled();
  });

  it('refuses a body changed after signing', async () => {
    const { controller } = setup();
    const changed = payload.replace('sub_1', 'sub_2');
    await expect(
      controller.webhook(
        { rawBody: Buffer.from(changed) } as never,
        signed(payload),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses unsigned requests', async () => {
    const { controller } = setup();
    await expect(
      controller.webhook({ rawBody: Buffer.from(payload) } as never, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
