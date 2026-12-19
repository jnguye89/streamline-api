import { ConfigService } from '@nestjs/config';

import { UserRepository } from 'src/repositories/user.repository';
import { PayoutRunService, runMonth } from './payout-run.service';
import { StripeService } from './third-party/stripe.service';

const now = new Date('2027-01-01T17:00:00Z');

/** Per Stripe account: whether it can be paid, and its released USD balance. */
type Acct = { enabled: boolean; available: number; fails?: boolean };

function setup(accounts: Record<string, Acct>, enabled?: string) {
  const client = {
    accounts: {
      retrieve: jest.fn((id: string) =>
        Promise.resolve({ id, payouts_enabled: accounts[id].enabled }),
      ),
    },
    balance: {
      retrieve: jest.fn(
        (_: object, { stripeAccount }: { stripeAccount: string }) =>
          Promise.resolve({
            available: [
              { amount: accounts[stripeAccount].available, currency: 'usd' },
              { amount: 9999, currency: 'eur' },
            ],
          }),
      ),
    },
    payouts: {
      create: jest.fn(
        (
          params: { amount: number },
          { stripeAccount }: { stripeAccount: string },
        ) =>
          accounts[stripeAccount].fails
            ? Promise.reject(new Error('No external account'))
            : Promise.resolve({
                id: `po_${stripeAccount}`,
                amount: params.amount,
              }),
      ),
    },
  };
  const users = {
    withStripeAccounts: jest.fn().mockResolvedValue(
      Object.keys(accounts).map((id) => ({
        auth0UserId: `auth0|${id}`,
        stripeAccountId: id,
      })),
    ),
  };
  const service = new PayoutRunService(
    { client } as unknown as StripeService,
    users as unknown as UserRepository,
    { get: jest.fn().mockReturnValue(enabled) } as unknown as ConfigService,
  );
  return { service, client };
}

describe('PayoutRunService', () => {
  it('pays out released balances of $25 or more, and lets smaller ones wait', async () => {
    const { service, client } = setup({
      acct_big: { enabled: true, available: 4210 },
      acct_exact: { enabled: true, available: 2500 },
      acct_small: { enabled: true, available: 2499 },
      acct_new: { enabled: false, available: 9000 },
      acct_owing: { enabled: true, available: -300 },
    });
    const results = await service.run({ dryRun: false, now });
    expect(results.map((r) => [r.accountId, r.outcome, r.amountCents])).toEqual(
      [
        ['acct_big', 'paid', 4210],
        ['acct_exact', 'paid', 2500],
        ['acct_small', 'below_minimum', 2499],
        ['acct_new', 'not_enabled', 0],
        ['acct_owing', 'below_minimum', 0],
      ],
    );
    expect(client.payouts.create).toHaveBeenCalledTimes(2);
    expect(client.payouts.create).toHaveBeenCalledWith(
      {
        amount: 4210,
        currency: 'usd',
        description: 'skriin earnings 2027-01',
        metadata: { auth0UserId: 'auth0|acct_big', run: '2027-01' },
      },
      // Once a month each: a second run can't pay again.
      {
        stripeAccount: 'acct_big',
        idempotencyKey: 'creator-payout-acct_big-2027-01',
      },
    );
  });

  it('pays no one in a dry run, but says what it would pay', async () => {
    const { service, client } = setup({
      acct_big: { enabled: true, available: 4210 },
    });
    const [result] = await service.run({ dryRun: true, now });
    expect(result).toMatchObject({ outcome: 'paid', amountCents: 4210 });
    expect(client.payouts.create).not.toHaveBeenCalled();
  });

  it('keeps going past a creator whose payout fails', async () => {
    const { service } = setup({
      acct_broken: { enabled: true, available: 3000, fails: true },
      acct_big: { enabled: true, available: 4210 },
    });
    const results = await service.run({ dryRun: false, now });
    expect(results[0]).toMatchObject({
      outcome: 'failed',
      error: 'No external account',
    });
    expect(results[1]).toMatchObject({
      outcome: 'paid',
      payoutId: 'po_acct_big',
    });
  });

  describe('monthly', () => {
    it('does nothing unless PAYOUT_RUN_ENABLED=true', async () => {
      const { service, client } = setup({
        acct_big: { enabled: true, available: 4210 },
      });
      await service.monthly();
      expect(client.accounts.retrieve).not.toHaveBeenCalled();
    });

    it('pays out where it’s switched on', async () => {
      const { service, client } = setup(
        { acct_big: { enabled: true, available: 4210 } },
        'true',
      );
      await service.monthly();
      expect(client.payouts.create).toHaveBeenCalledTimes(1);
    });
  });

  it('names the month in UTC', () => {
    expect(runMonth(new Date('2027-01-31T23:59:59Z'))).toBe('2027-01');
    expect(runMonth(new Date('2027-02-01T00:00:00Z'))).toBe('2027-02');
  });
});
