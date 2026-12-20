import { BadGatewayException, ForbiddenException } from '@nestjs/common';

import { UserRepository } from 'src/repositories/user.repository';
import { CreatorPayoutsService } from './creator-payouts.service';
import { StripeService } from './third-party/stripe.service';
import { UserService } from './user.service';

const auth0UserId = 'auth0|creator';
const urls = {
  returnUrl: 'https://api.test/creator/stripe/return',
  refreshUrl: 'https://api.test/creator/stripe/refresh',
};

/** An adult's birthday, whatever year the tests run in. */
const adult = `${new Date().getUTCFullYear() - 30}-01-01`;
const minor = `${new Date().getUTCFullYear() - 16}-01-01`;

function stripeError(code: string) {
  return Object.assign(new Error(code), {
    type: 'StripeInvalidRequestError',
    code,
  });
}

function setup(user: {
  birthDate?: string | null;
  stripeAccountId?: string | null;
}) {
  const client = {
    accounts: {
      create: jest.fn().mockResolvedValue({ id: 'acct_new' }),
      retrieve: jest.fn().mockResolvedValue({
        id: user.stripeAccountId,
        details_submitted: false,
        payouts_enabled: false,
      }),
    },
    accountLinks: {
      create: jest
        .fn()
        .mockResolvedValue({ url: 'https://connect.stripe.com/setup/e/x' }),
    },
  };
  const users = {
    getUser: jest
      .fn()
      .mockResolvedValue({ auth0UserId, birthDate: adult, ...user }),
  };
  const userRepo = {
    setStripeAccountId: jest.fn().mockResolvedValue(undefined),
  };
  const service = new CreatorPayoutsService(
    { client } as unknown as StripeService,
    users as unknown as UserService,
    userRepo as unknown as UserRepository,
  );
  return { service, client, userRepo };
}

describe('CreatorPayoutsService', () => {
  describe('getStatus', () => {
    it('is not started without a Stripe account', async () => {
      const { service, client } = setup({ stripeAccountId: null });
      await expect(service.getStatus(auth0UserId)).resolves.toEqual({
        status: 'not_started',
      });
      expect(client.accounts.retrieve).not.toHaveBeenCalled();
    });

    it('is pending until Stripe can pay out', async () => {
      const { service } = setup({ stripeAccountId: 'acct_1' });
      await expect(service.getStatus(auth0UserId)).resolves.toEqual({
        status: 'pending',
      });
    });

    it('is ready once signup is done and payouts are on', async () => {
      const { service, client } = setup({ stripeAccountId: 'acct_1' });
      client.accounts.retrieve.mockResolvedValue({
        id: 'acct_1',
        details_submitted: true,
        payouts_enabled: true,
      });
      await expect(service.getStatus(auth0UserId)).resolves.toEqual({
        status: 'ready',
      });
      expect(client.accounts.retrieve).toHaveBeenCalledTimes(1);
    });

    it('forgets an account Stripe no longer has', async () => {
      const { service, client, userRepo } = setup({
        stripeAccountId: 'acct_gone',
      });
      client.accounts.retrieve.mockRejectedValue(
        stripeError('resource_missing'),
      );
      await expect(service.getStatus(auth0UserId)).resolves.toEqual({
        status: 'not_started',
      });
      expect(userRepo.setStripeAccountId).toHaveBeenCalledWith(
        auth0UserId,
        null,
      );
    });

    it('answers 502 when Stripe fails', async () => {
      const { service, client } = setup({ stripeAccountId: 'acct_1' });
      client.accounts.retrieve.mockRejectedValue(
        stripeError('api_connection_error'),
      );
      await expect(service.getStatus(auth0UserId)).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });
  });

  describe('startOnboarding', () => {
    it('makes an Express account the first time, then a signup link', async () => {
      const { service, client, userRepo } = setup({ stripeAccountId: null });
      await expect(service.startOnboarding(auth0UserId, urls)).resolves.toEqual(
        {
          url: 'https://connect.stripe.com/setup/e/x',
        },
      );
      const [params, options] = client.accounts.create.mock.calls[0] as [
        unknown,
        unknown,
      ];
      expect(params).toMatchObject({
        country: 'US',
        controller: {
          fees: { payer: 'application' },
          losses: { payments: 'application' },
          stripe_dashboard: { type: 'express' },
        },
        capabilities: { transfers: { requested: true } },
        settings: { payouts: { schedule: { interval: 'manual' } } },
        metadata: { auth0UserId },
      });
      expect(options).toEqual({
        idempotencyKey: `connect-account-${auth0UserId}-first-${Math.floor(Date.now() / 60_000)}`,
      });
      expect(userRepo.setStripeAccountId).toHaveBeenCalledWith(
        auth0UserId,
        'acct_new',
      );
      expect(client.accountLinks.create).toHaveBeenCalledWith({
        account: 'acct_new',
        type: 'account_onboarding',
        return_url: urls.returnUrl,
        refresh_url: urls.refreshUrl,
      });
    });

    it('tries Stripe again after a failure instead of replaying the saved one', async () => {
      const { service, client } = setup({ stripeAccountId: null });
      const now = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.UTC(2026, 11, 20, 4, 26));
      client.accounts.create.mockRejectedValueOnce(
        stripeError('invalid_request'),
      );
      await expect(
        service.startOnboarding(auth0UserId, urls),
      ).rejects.toBeDefined();
      now.mockReturnValue(Date.UTC(2026, 11, 20, 4, 52));
      await service.startOnboarding(auth0UserId, urls);
      const keys = client.accounts.create.mock.calls.map(
        (c) =>
          (c as unknown as [unknown, { idempotencyKey: string }])[1]
            .idempotencyKey,
      );
      expect(keys[0]).not.toEqual(keys[1]);
      now.mockRestore();
    });

    it('reuses the account they already have', async () => {
      const { service, client } = setup({ stripeAccountId: 'acct_1' });
      await service.startOnboarding(auth0UserId, urls);
      expect(client.accounts.create).not.toHaveBeenCalled();
      expect(client.accountLinks.create).toHaveBeenCalledWith(
        expect.objectContaining({ account: 'acct_1' }),
      );
    });

    it('starts over when Stripe no longer has their account', async () => {
      const { service, client } = setup({ stripeAccountId: 'acct_gone' });
      client.accounts.retrieve.mockRejectedValue(
        stripeError('resource_missing'),
      );
      await service.startOnboarding(auth0UserId, urls);
      expect(client.accounts.create).toHaveBeenCalled();
    });

    it.each([
      [null, 'birthdate_required'],
      [minor, 'too_young_to_get_paid'],
    ])('refuses birth date %p with %s', async (birthDate, code) => {
      const { service, client } = setup({ birthDate, stripeAccountId: null });
      const attempt = service.startOnboarding(auth0UserId, urls);
      await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
      await expect(attempt).rejects.toMatchObject({ response: { code } });
      expect(client.accounts.create).not.toHaveBeenCalled();
    });
  });
});
