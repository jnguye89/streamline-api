import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

import { SubscriptionRepository } from 'src/repositories/subscription.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { CreatorPayoutsService } from './creator-payouts.service';
import { SubscriptionsService } from './subscriptions.service';
import { Auth0Service } from './third-party/auth0.service';
import { StripeService } from './third-party/stripe.service';

const fan = 'auth0|fan';
const creatorId = 'auth0|creator';
const urls = {
  successUrl: 'https://api.test/subscriptions/return?status=success',
  cancelUrl: 'https://api.test/subscriptions/return?status=cancel',
};

type Row = Record<string, unknown>;

function setup(
  opts: {
    creator?: Row | null;
    fan?: Row;
    latest?: Row | null;
    accountId?: string | null;
    fee?: string;
    /** Their checked email in Auth0; an Error makes the lookup fail. */
    email?: string | null | Error;
    /** Rows of people paying the creator now. */
    paying?: Row[];
    /** Rows of the creator's subscribers' subscriptions that haven't ended. */
    unended?: Row[];
  } = {},
) {
  const creator =
    opts.creator === null
      ? null
      : {
          auth0UserId: creatorId,
          username: 'maya',
          subscriptionPriceCents: 499,
          ...opts.creator,
        };
  const people: Record<string, Row | null> = {
    [creatorId]: creator,
    [fan]: { auth0UserId: fan, username: 'fan', ...opts.fan },
  };
  const client = {
    customers: {
      retrieve: jest.fn().mockResolvedValue({ id: 'cus_old' }),
      create: jest.fn().mockResolvedValue({ id: 'cus_new' }),
      update: jest.fn().mockResolvedValue({ id: 'cus_old' }),
    },
    prices: {
      create: jest
        .fn()
        .mockResolvedValue({ id: 'price_new', product: 'prod_new' }),
    },
    checkout: {
      sessions: {
        create: jest
          .fn()
          .mockResolvedValue({ url: 'https://checkout.stripe.com/c/x' }),
      },
    },
    subscriptions: {
      retrieve: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      list: jest.fn().mockReturnValue([]),
      cancel: jest.fn().mockResolvedValue({}),
    },
    invoices: { retrieve: jest.fn() },
    invoicePayments: { list: jest.fn().mockReturnValue([]) },
    refunds: { create: jest.fn().mockResolvedValue({ id: 're_1' }) },
    billingPortal: {
      configurations: {
        list: jest.fn().mockResolvedValue({ data: [] }),
        create: jest.fn().mockResolvedValue({ id: 'bpc_new' }),
      },
      sessions: {
        create: jest
          .fn()
          .mockResolvedValue({ url: 'https://billing.stripe.com/p/x' }),
      },
    },
  };
  const users = {
    getUser: jest.fn((id: string) => Promise.resolve(people[id] ?? null)),
    setStripeCustomerId: jest.fn().mockResolvedValue(undefined),
    setStripePrice: jest.fn().mockResolvedValue(undefined),
  };
  const subscriptions = {
    latest: jest.fn().mockResolvedValue(opts.latest ?? null),
    upsert: jest.fn().mockResolvedValue(undefined),
    subscribedTo: jest.fn().mockResolvedValue(opts.paying ?? []),
    unendedTo: jest.fn().mockResolvedValue(opts.unended ?? []),
  };
  const payouts = {
    payableAccountId: jest
      .fn()
      .mockResolvedValue(
        opts.accountId === undefined ? 'acct_creator' : opts.accountId,
      ),
  };
  const config = { get: jest.fn(() => opts.fee) };
  const email = opts.email === undefined ? 'fan@example.com' : opts.email;
  const auth0 = {
    getVerifiedEmail: jest.fn(() =>
      email instanceof Error ? Promise.reject(email) : Promise.resolve(email),
    ),
  };
  const service = new SubscriptionsService(
    { client } as unknown as StripeService,
    payouts as unknown as CreatorPayoutsService,
    users as unknown as UserRepository,
    subscriptions as unknown as SubscriptionRepository,
    config as unknown as ConfigService,
    auth0 as unknown as Auth0Service,
  );
  return { service, client, users, subscriptions, auth0 };
}

function sessionParams(client: ReturnType<typeof setup>['client']) {
  return (
    client.checkout.sessions.create.mock.calls as unknown[][]
  )[0][0] as Record<string, unknown>;
}

describe('SubscriptionsService', () => {
  describe('view', () => {
    it('shows the price and that they are not subscribed', async () => {
      const { service } = setup();
      await expect(service.view(fan, creatorId)).resolves.toEqual({
        priceCents: 499,
        available: true,
        subscribed: false,
        status: null,
        subscribedPriceCents: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
      });
    });

    it('is unavailable until the creator can be paid', async () => {
      const { service } = setup({ accountId: null });
      await expect(service.view(fan, creatorId)).resolves.toMatchObject({
        available: false,
      });
    });

    it.each(['active', 'trialing', 'past_due'])(
      'counts %s as subscribed',
      async (status) => {
        const end = new Date('2027-01-08T00:00:00Z');
        const { service } = setup({
          latest: {
            status,
            priceCents: 299,
            currentPeriodEnd: end,
            cancelAtPeriodEnd: true,
          },
        });
        await expect(service.view(fan, creatorId)).resolves.toMatchObject({
          subscribed: true,
          status,
          subscribedPriceCents: 299,
          currentPeriodEnd: end.toISOString(),
          cancelAtPeriodEnd: true,
        });
      },
    );

    it.each(['canceled', 'incomplete', 'incomplete_expired', 'unpaid'])(
      'does not count %s',
      async (status) => {
        const { service } = setup({ latest: { status, priceCents: 499 } });
        await expect(service.view(fan, creatorId)).resolves.toMatchObject({
          subscribed: false,
        });
      },
    );

    it('404s for a deleted creator', async () => {
      const { service } = setup({ creator: { deletedAt: new Date() } });
      await expect(service.view(fan, creatorId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('passOnPriceCut', () => {
    const row = (id: string, priceCents: number) => ({
      source: 'stripe',
      stripeSubscriptionId: id,
      priceCents,
    });
    const stripeSub = (id: string, price: string) => ({
      id,
      items: { data: [{ id: `si_${id}`, price: { id: price } }] },
    });

    it('moves only those paying more down to the new price, from the next bill', async () => {
      const { service, client } = setup({
        creator: { subscriptionPriceCents: 299 },
        paying: [
          row('sub_high', 499),
          row('sub_same', 299),
          row('sub_low', 199),
        ],
      });
      client.subscriptions.retrieve.mockResolvedValue(
        stripeSub('sub_high', 'price_old'),
      );
      await expect(service.passOnPriceCut(creatorId)).resolves.toBe(1);
      expect(client.prices.create).toHaveBeenCalledWith(
        expect.objectContaining({ unit_amount: 299 }),
        expect.anything(),
      );
      expect(client.subscriptions.retrieve).toHaveBeenCalledTimes(1);
      expect(client.subscriptions.update).toHaveBeenCalledWith(
        'sub_high',
        {
          items: [{ id: 'si_sub_high', price: 'price_new' }],
          proration_behavior: 'none',
        },
        { idempotencyKey: 'price-cut-sub_high-price_new' },
      );
    });

    it('moves no one after a raise', async () => {
      const { service, client } = setup({
        creator: { subscriptionPriceCents: 999 },
        paying: [row('sub_a', 299), row('sub_b', 499)],
      });
      await expect(service.passOnPriceCut(creatorId)).resolves.toBe(0);
      expect(client.prices.create).not.toHaveBeenCalled();
      expect(client.subscriptions.update).not.toHaveBeenCalled();
    });

    it('carries on past one Stripe won’t move', async () => {
      const { service, client } = setup({
        creator: { subscriptionPriceCents: 299 },
        paying: [row('sub_a', 499), row('sub_b', 499)],
      });
      client.subscriptions.retrieve.mockImplementation((id: string) =>
        Promise.resolve(stripeSub(id, 'price_old')),
      );
      client.subscriptions.update
        .mockRejectedValueOnce(new Error('No such subscription'))
        .mockResolvedValueOnce({});
      await expect(service.passOnPriceCut(creatorId)).resolves.toBe(1);
      expect(client.subscriptions.update).toHaveBeenCalledTimes(2);
    });
  });

  describe('portal', () => {
    const back = 'https://api.test/subscriptions/manage-return';

    it('404s before they’ve ever subscribed', async () => {
      const { service, client } = setup();
      await expect(service.portal(fan, back)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(client.billingPortal.sessions.create).not.toHaveBeenCalled();
    });

    it('opens the billing page, making its settings the first time', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_old' },
      });
      await expect(service.portal(fan, back)).resolves.toEqual({
        url: 'https://billing.stripe.com/p/x',
      });
      const settings = (
        client.billingPortal.configurations.create.mock.calls as unknown[][]
      )[0][0];
      expect(settings).toMatchObject({
        features: {
          subscription_cancel: { enabled: true, mode: 'at_period_end' },
          subscription_update: { enabled: false },
        },
      });
      expect(client.billingPortal.sessions.create).toHaveBeenCalledWith({
        customer: 'cus_old',
        configuration: 'bpc_new',
        return_url: back,
      });
    });

    it('reuses skriin’s settings already in Stripe, and remembers them', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_old' },
      });
      client.billingPortal.configurations.list.mockResolvedValue({
        data: [
          { id: 'bpc_other', metadata: {} },
          { id: 'bpc_ours', metadata: { app: 'skriin-subscriptions-v1' } },
        ],
      });
      await service.portal(fan, back);
      await service.portal(fan, back);
      expect(client.billingPortal.configurations.create).not.toHaveBeenCalled();
      expect(client.billingPortal.configurations.list).toHaveBeenCalledTimes(1);
      expect(client.billingPortal.sessions.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ configuration: 'bpc_ours' }),
      );
    });
  });

  describe('checkout', () => {
    it('opens Checkout paying the creator, keeping skriin’s fee', async () => {
      const { service, client, users } = setup();
      await expect(service.checkout(fan, creatorId, urls)).resolves.toEqual({
        url: 'https://checkout.stripe.com/c/x',
      });
      expect(client.customers.create).toHaveBeenCalledWith(
        { email: 'fan@example.com', metadata: { auth0UserId: fan } },
        { idempotencyKey: `customer-${fan}-first` },
      );
      expect(users.setStripeCustomerId).toHaveBeenCalledWith(fan, 'cus_new');
      expect(
        (client.prices.create.mock.calls as unknown[][])[0][0],
      ).toMatchObject({
        currency: 'usd',
        unit_amount: 499,
        recurring: { interval: 'month' },
        product_data: { name: 'maya on skriin' },
      });
      expect(users.setStripePrice).toHaveBeenCalledWith(creatorId, {
        productId: 'prod_new',
        priceId: 'price_new',
        priceCents: 499,
      });
      expect(sessionParams(client)).toMatchObject({
        mode: 'subscription',
        customer: 'cus_new',
        line_items: [{ price: 'price_new', quantity: 1 }],
        subscription_data: {
          application_fee_percent: 10,
          transfer_data: { destination: 'acct_creator' },
          metadata: { subscriberId: fan, creatorId },
        },
        success_url: urls.successUrl,
        cancel_url: urls.cancelUrl,
      });
    });

    it('uses PLATFORM_FEE_PERCENT when set', async () => {
      const { service, client } = setup({ fee: '20' });
      await service.checkout(fan, creatorId, urls);
      expect(sessionParams(client)).toMatchObject({
        subscription_data: { application_fee_percent: 20 },
      });
    });

    it('reuses their customer and the creator’s price when it still matches', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_old' },
        creator: {
          stripeProductId: 'prod_1',
          stripePriceId: 'price_1',
          stripePriceCents: 499,
        },
      });
      await service.checkout(fan, creatorId, urls);
      expect(client.customers.create).not.toHaveBeenCalled();
      expect(client.prices.create).not.toHaveBeenCalled();
      expect(sessionParams(client)).toMatchObject({
        customer: 'cus_old',
        line_items: [{ price: 'price_1', quantity: 1 }],
      });
    });

    it('makes a new price on the same product after a price change', async () => {
      const { service, client } = setup({
        creator: {
          subscriptionPriceCents: 999,
          stripeProductId: 'prod_1',
          stripePriceId: 'price_1',
          stripePriceCents: 499,
        },
      });
      await service.checkout(fan, creatorId, urls);
      const params = (
        client.prices.create.mock.calls as unknown[][]
      )[0][0] as Row;
      expect(params).toMatchObject({ unit_amount: 999, product: 'prod_1' });
      expect(params).not.toHaveProperty('product_data');
    });

    it('makes the customer without an email when Auth0 has no checked one', async () => {
      const { service, client } = setup({ email: null });
      await service.checkout(fan, creatorId, urls);
      expect((client.customers.create.mock.calls as unknown[][])[0][0]).toEqual(
        { metadata: { auth0UserId: fan } },
      );
    });

    it('still opens Checkout when Auth0 can’t be reached', async () => {
      const { service, client } = setup({ email: new Error('auth0 down') });
      await expect(service.checkout(fan, creatorId, urls)).resolves.toEqual({
        url: 'https://checkout.stripe.com/c/x',
      });
      expect((client.customers.create.mock.calls as unknown[][])[0][0]).toEqual(
        { metadata: { auth0UserId: fan } },
      );
    });

    it('adds their email to an existing customer that has none', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_old' },
      });
      await service.checkout(fan, creatorId, urls);
      expect(client.customers.update).toHaveBeenCalledWith('cus_old', {
        email: 'fan@example.com',
      });
    });

    it('keeps the email an existing customer already has', async () => {
      const { service, client, auth0 } = setup({
        fan: { stripeCustomerId: 'cus_old' },
      });
      client.customers.retrieve.mockResolvedValue({
        id: 'cus_old',
        email: 'typed@example.com',
      });
      await service.checkout(fan, creatorId, urls);
      expect(client.customers.update).not.toHaveBeenCalled();
      expect(auth0.getVerifiedEmail).not.toHaveBeenCalled();
    });

    it('makes a new customer when Stripe no longer has theirs', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_old' },
      });
      client.customers.retrieve.mockResolvedValue({
        id: 'cus_old',
        deleted: true,
      });
      await service.checkout(fan, creatorId, urls);
      expect(client.customers.create).toHaveBeenCalled();
    });

    it('refuses subscribing to yourself', async () => {
      const { service } = setup();
      await expect(
        service.checkout(creatorId, creatorId, urls),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses when already subscribed', async () => {
      const { service, client } = setup({ latest: { status: 'active' } });
      await expect(
        service.checkout(fan, creatorId, urls),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('lets someone whose subscription ended subscribe again', async () => {
      const { service, client } = setup({ latest: { status: 'canceled' } });
      await service.checkout(fan, creatorId, urls);
      expect(client.checkout.sessions.create).toHaveBeenCalled();
    });

    it('refuses while the creator can’t be paid', async () => {
      const { service } = setup({ accountId: null });
      await expect(
        service.checkout(fan, creatorId, urls),
      ).rejects.toMatchObject({ response: { code: 'creator_not_ready' } });
    });

    it('404s for no such creator', async () => {
      const { service } = setup({ creator: null });
      await expect(
        service.checkout(fan, creatorId, urls),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('endForDeletedAccount', () => {
    const sub = (
      id: string,
      status = 'active',
      latest_invoice = `in_${id}`,
    ) => ({
      id,
      status,
      latest_invoice,
      metadata: {},
      items: { data: [] },
    });
    const unended = (id: string) => ({
      source: 'stripe',
      stripeSubscriptionId: id,
      status: 'active',
    });

    it('stops what they subscribe to now, with no refund', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_fan' },
      });
      client.subscriptions.list.mockReturnValue([
        sub('sub_live'),
        sub('sub_over', 'canceled'),
        sub('sub_late', 'past_due'),
      ]);
      client.subscriptions.retrieve.mockResolvedValue(sub('sub_x'));

      await expect(service.endForDeletedAccount(fan)).resolves.toEqual({
        cancelled: 2,
        refunded: 0,
      });
      expect(client.subscriptions.list).toHaveBeenCalledWith(
        expect.objectContaining({ customer: 'cus_fan', status: 'all' }),
      );
      expect(
        (client.subscriptions.cancel.mock.calls as unknown[][]).map(
          (c) => c[0],
        ),
      ).toEqual(['sub_live', 'sub_late']);
      expect(client.subscriptions.cancel).toHaveBeenCalledWith(
        'sub_live',
        { prorate: false, invoice_now: false },
        { idempotencyKey: 'account-deleted-cancel-sub_live' },
      );
      expect(client.refunds.create).not.toHaveBeenCalled();
    });

    it('stops their subscribers’ subscriptions, refunding the month underway from creator and fee', async () => {
      const { service, client } = setup({ unended: [unended('sub_fan')] });
      const order: string[] = [];
      client.subscriptions.retrieve.mockResolvedValue(sub('sub_fan'));
      client.invoices.retrieve.mockResolvedValue({
        id: 'in_sub_fan',
        status: 'paid',
        amount_paid: 499,
      });
      client.invoicePayments.list.mockReturnValue([
        {
          id: 'inpay_1',
          payment: { type: 'payment_intent', payment_intent: 'pi_1' },
        },
      ]);
      client.refunds.create.mockImplementation(() => {
        order.push('refund');
        return Promise.resolve({ id: 're_1' });
      });
      client.subscriptions.cancel.mockImplementation(() => {
        order.push('cancel');
        return Promise.resolve({});
      });

      await expect(service.endForDeletedAccount(creatorId)).resolves.toEqual({
        cancelled: 1,
        refunded: 1,
      });
      expect(client.invoicePayments.list).toHaveBeenCalledWith({
        invoice: 'in_sub_fan',
        status: 'paid',
      });
      expect(client.refunds.create).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_intent: 'pi_1',
          reverse_transfer: true,
          refund_application_fee: true,
        }),
        { idempotencyKey: 'account-deleted-refund-inpay_1' },
      );
      // Refund first, so a retry after a failed cancel still refunds.
      expect(order).toEqual(['refund', 'cancel']);
    });

    it('refunds nothing when the month underway wasn’t paid', async () => {
      const { service, client } = setup({ unended: [unended('sub_fan')] });
      client.subscriptions.retrieve.mockResolvedValue(
        sub('sub_fan', 'past_due'),
      );
      client.invoices.retrieve.mockResolvedValue({
        id: 'in_sub_fan',
        status: 'open',
        amount_paid: 0,
      });

      await service.endForDeletedAccount(creatorId);
      expect(client.refunds.create).not.toHaveBeenCalled();
      expect(client.subscriptions.cancel).toHaveBeenCalledTimes(1);
    });

    it('skips subscriptions already ended or gone from Stripe, and payments already refunded', async () => {
      const { service, client } = setup({
        unended: [unended('sub_gone'), unended('sub_over'), unended('sub_fan')],
      });
      client.subscriptions.retrieve.mockImplementation((id: string) => {
        if (id === 'sub_gone')
          return Promise.reject(
            Object.assign(new Error('No such subscription'), {
              type: 'StripeInvalidRequestError',
              code: 'resource_missing',
            }),
          );
        return Promise.resolve(
          sub(id, id === 'sub_over' ? 'canceled' : 'active'),
        );
      });
      client.invoices.retrieve.mockResolvedValue({
        id: 'in_sub_fan',
        status: 'paid',
        amount_paid: 499,
      });
      client.invoicePayments.list.mockReturnValue([
        { id: 'inpay_1', payment: { type: 'charge', charge: 'ch_1' } },
      ]);
      client.refunds.create.mockRejectedValue(
        Object.assign(new Error('already refunded'), {
          type: 'StripeInvalidRequestError',
          code: 'charge_already_refunded',
        }),
      );

      await expect(service.endForDeletedAccount(creatorId)).resolves.toEqual({
        cancelled: 1,
        refunded: 0,
      });
      expect(
        (client.subscriptions.cancel.mock.calls as unknown[][]).map(
          (c) => c[0],
        ),
      ).toEqual(['sub_fan']);
    });

    it('fails, as a 502, when Stripe can’t cancel', async () => {
      const { service, client } = setup({
        fan: { stripeCustomerId: 'cus_fan' },
      });
      client.subscriptions.list.mockReturnValue([sub('sub_live')]);
      client.subscriptions.cancel.mockRejectedValue(
        Object.assign(new Error('down'), { type: 'StripeAPIError' }),
      );

      await expect(service.endForDeletedAccount(fan)).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });

    it('asks Stripe nothing for someone who never paid or was paid', async () => {
      const { service, client } = setup();

      await expect(service.endForDeletedAccount(fan)).resolves.toEqual({
        cancelled: 0,
        refunded: 0,
      });
      expect(client.subscriptions.list).not.toHaveBeenCalled();
      expect(client.subscriptions.retrieve).not.toHaveBeenCalled();
    });
  });

  describe('webhooks', () => {
    const stripeSub = {
      id: 'sub_1',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: { subscriberId: fan, creatorId },
      items: {
        data: [
          { current_period_end: 1_800_000_000, price: { unit_amount: 499 } },
        ],
      },
    };

    function event(type: string, object: Row) {
      return { id: 'evt_1', type, data: { object } } as unknown as Stripe.Event;
    }

    it('saves the subscription a finished checkout made', async () => {
      const { service, client, subscriptions } = setup();
      client.subscriptions.retrieve.mockResolvedValue(stripeSub);
      await service.handleEvent(
        event('checkout.session.completed', { subscription: 'sub_1' }),
      );
      expect(client.subscriptions.retrieve).toHaveBeenCalledWith('sub_1');
      expect(subscriptions.upsert).toHaveBeenCalledWith({
        subscriberId: fan,
        creatorId,
        source: 'stripe',
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        priceCents: 499,
        currentPeriodEnd: new Date(1_800_000_000 * 1000),
        cancelAtPeriodEnd: false,
      });
    });

    it('reads the latest state from Stripe, not the event', async () => {
      const { service, client, subscriptions } = setup();
      client.subscriptions.retrieve.mockResolvedValue({
        ...stripeSub,
        status: 'canceled',
      });
      await service.handleEvent(
        event('customer.subscription.updated', {
          id: 'sub_1',
          status: 'active',
        }),
      );
      expect(subscriptions.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'canceled' }),
      );
    });

    it('counts a cancel from Stripe’s billing page (cancel_at) as ending', async () => {
      const { service, client, subscriptions } = setup();
      client.subscriptions.retrieve.mockResolvedValue({
        ...stripeSub,
        cancel_at: 1_800_000_000,
      });
      await service.handleEvent(
        event('customer.subscription.updated', { id: 'sub_1' }),
      );
      expect(subscriptions.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'active', cancelAtPeriodEnd: true }),
      );
    });

    it('skips subscriptions that aren’t skriin’s', async () => {
      const { service, client, subscriptions } = setup();
      client.subscriptions.retrieve.mockResolvedValue({
        ...stripeSub,
        metadata: {},
      });
      await service.handleEvent(
        event('customer.subscription.created', { id: 'sub_1' }),
      );
      expect(subscriptions.upsert).not.toHaveBeenCalled();
    });

    it('ignores other events', async () => {
      const { service, client } = setup();
      await service.handleEvent(event('invoice.paid', { id: 'in_1' }));
      expect(client.subscriptions.retrieve).not.toHaveBeenCalled();
    });
  });
});
