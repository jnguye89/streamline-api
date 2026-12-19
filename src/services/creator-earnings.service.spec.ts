import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SubscriptionRepository } from 'src/repositories/subscription.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { CreatorEarningsService } from './creator-earnings.service';
import { StripeService } from './third-party/stripe.service';

const creatorId = 'auth0|maya';
const day = (d: number) => Date.UTC(2026, 11, d) / 1000;

function setup({
  stripeAccountId = 'acct_maya' as string | null,
  paying = [] as {
    subscriberId: string;
    priceCents: number;
    cancelAtPeriodEnd: boolean;
  }[],
  fee = undefined as string | undefined,
} = {}) {
  const client = {
    balance: {
      retrieve: jest.fn().mockResolvedValue({
        available: [{ amount: 1200, currency: 'usd' }],
        pending: [
          { amount: 523, currency: 'usd' },
          { amount: 99, currency: 'eur' },
        ],
      }),
    },
    balanceTransactions: {
      list: jest.fn().mockResolvedValue({
        data: [
          {
            id: 'txn_pay',
            type: 'payment',
            amount: 299,
            fee: 30,
            net: 269,
            status: 'pending',
            created: day(19),
            available_on: day(26),
          },
          {
            id: 'txn_other',
            type: 'adjustment',
            amount: 5,
            fee: 0,
            net: 5,
            status: 'available',
            created: day(18),
            available_on: day(18),
          },
          {
            id: 'txn_out',
            type: 'payout',
            amount: -2600,
            fee: 0,
            net: -2600,
            status: 'available',
            created: day(1),
            available_on: day(1),
          },
        ],
      }),
    },
    accounts: {
      createLoginLink: jest
        .fn()
        .mockResolvedValue({ url: 'https://connect.stripe.com/express/x' }),
    },
  };
  const users = {
    getUser: jest.fn().mockResolvedValue({ stripeAccountId }),
  };
  const subscriptions = { subscribedTo: jest.fn().mockResolvedValue(paying) };
  const config = { get: jest.fn().mockReturnValue(fee) };
  const service = new CreatorEarningsService(
    { client } as unknown as StripeService,
    users as unknown as UserRepository,
    subscriptions as unknown as SubscriptionRepository,
    config as unknown as ConfigService,
  );
  return { service, client };
}

describe('CreatorEarningsService', () => {
  const paying = [
    { subscriberId: 'a', priceCents: 299, cancelAtPeriodEnd: false },
    { subscriberId: 'b', priceCents: 499, cancelAtPeriodEnd: false },
    { subscriberId: 'c', priceCents: 999, cancelAtPeriodEnd: true },
  ];

  it('counts subscribers, and next month’s renewals after skriin’s share', async () => {
    const { service } = setup({ paying });
    const e = await service.earnings(creatorId);
    expect(e.subscribers).toBe(3);
    // 299 + 499 renew (the cancelled 999 doesn't), less 10%.
    expect(e.monthlyCents).toBe(718);
    expect(e.feePercent).toBe(10);
    expect(e.payoutMinimumCents).toBe(2500);
  });

  it('uses PLATFORM_FEE_PERCENT', async () => {
    const { service } = setup({ paying, fee: '20' });
    expect((await service.earnings(creatorId)).monthlyCents).toBe(638);
  });

  it('reads the balance and latest payments from their Stripe account', async () => {
    const { service, client } = setup();
    const e = await service.earnings(creatorId);
    expect(client.balance.retrieve).toHaveBeenCalledWith(
      {},
      { stripeAccount: 'acct_maya' },
    );
    expect(e).toMatchObject({
      connected: true,
      availableCents: 1200,
      pendingCents: 523,
    });
    expect(e.recent).toEqual([
      {
        id: 'txn_pay',
        kind: 'subscription',
        amountCents: 299,
        feeCents: 30,
        netCents: 269,
        createdAt: '2026-12-19T00:00:00.000Z',
        availableOn: '2026-12-26T00:00:00.000Z',
        pending: true,
      },
      expect.objectContaining({
        id: 'txn_out',
        kind: 'payout',
        netCents: -2600,
      }),
    ]);
  });

  it('shows counts only before they have a Stripe account', async () => {
    const { service, client } = setup({ stripeAccountId: null, paying });
    const e = await service.earnings(creatorId);
    expect(e).toMatchObject({ connected: false, subscribers: 3, recent: [] });
    expect(client.balance.retrieve).not.toHaveBeenCalled();
  });

  it('signs them in to their Stripe dashboard', async () => {
    const { service, client } = setup();
    await expect(service.dashboard(creatorId)).resolves.toEqual({
      url: 'https://connect.stripe.com/express/x',
    });
    expect(client.accounts.createLoginLink).toHaveBeenCalledWith('acct_maya');
  });

  it('404s the dashboard before signup', async () => {
    const { service } = setup({ stripeAccountId: null });
    await expect(service.dashboard(creatorId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
