import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { Auth0UserDto } from 'src/dto/auth0-user.dto';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { Auth0Service } from './third-party/auth0.service';
import { S3Service } from './third-party/s3.service';
import { UserService } from './user.service';

describe('UserService', () => {
  const auth0UserId = 'google-oauth2|104069028515521279772';

  it('provisions an Auth0 user when the local user does not exist', async () => {
    const userRepo = {
      getUser: jest.fn().mockResolvedValue(undefined),
      createUser: jest
        .fn()
        .mockImplementation(
          (user: Auth0UserDto): Promise<Auth0UserDto> => Promise.resolve(user),
        ),
    };
    const auth0Service = {
      getUser: jest.fn().mockResolvedValue({ username: 'streamer' }),
    };
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: UserRepository, useValue: userRepo },
        { provide: Auth0Service, useValue: auth0Service },
        { provide: S3Service, useValue: {} },
        { provide: ModerationRepository, useValue: {} },
      ],
    }).compile();
    const service = module.get(UserService);

    const user = await service.getAuth0User(auth0UserId);

    expect(user).toEqual(
      expect.objectContaining({
        auth0UserId,
        username: 'streamer',
      }),
    );
    expect(userRepo.createUser).toHaveBeenCalledTimes(1);
  });

  describe('updatePicture', () => {
    const pictureUrl =
      'https://bucket.s3.us-west-1.amazonaws.com/avatars/abc.jpeg';
    const image = {
      mimetype: 'image/jpeg',
      buffer: Buffer.from('jpeg'),
    } as Express.Multer.File;

    async function setup(
      updatePicture = jest.fn().mockResolvedValue(undefined),
    ) {
      const s3Service = {
        uploadProfilePicture: jest.fn().mockResolvedValue(pictureUrl),
      };
      const auth0Service = { updatePicture };
      const userRepo = {
        updatePicture: jest.fn().mockResolvedValue(undefined),
      };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: UserRepository, useValue: userRepo },
          { provide: Auth0Service, useValue: auth0Service },
          { provide: S3Service, useValue: s3Service },
          { provide: ModerationRepository, useValue: {} },
        ],
      }).compile();
      return {
        service: module.get(UserService),
        s3Service,
        auth0Service,
        userRepo,
      };
    }

    it('uploads the image and sets it as the Auth0 picture', async () => {
      const { service, s3Service, auth0Service, userRepo } = await setup();

      const result = await service.updatePicture(auth0UserId, image);

      expect(result).toEqual({ picture: pictureUrl });
      expect(s3Service.uploadProfilePicture).toHaveBeenCalledWith(image);
      expect(auth0Service.updatePicture).toHaveBeenCalledWith(
        auth0UserId,
        pictureUrl,
      );
      // Stored locally too, so other users see it without waiting for a resync.
      expect(userRepo.updatePicture).toHaveBeenCalledWith(
        auth0UserId,
        pictureUrl,
      );
    });

    it('rejects a request without a file', async () => {
      const { service, s3Service } = await setup();

      await expect(
        service.updatePicture(auth0UserId, undefined),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(s3Service.uploadProfilePicture).not.toHaveBeenCalled();
    });

    it('rejects files that are not supported images', async () => {
      const { service, s3Service } = await setup();
      const pdf = { ...image, mimetype: 'application/pdf' };

      await expect(
        service.updatePicture(auth0UserId, pdf),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(s3Service.uploadProfilePicture).not.toHaveBeenCalled();
    });

    it('reports a bad gateway when Auth0 refuses the update', async () => {
      const { service } = await setup(
        jest.fn().mockRejectedValue(new Error('Insufficient scope')),
      );

      await expect(
        service.updatePicture(auth0UserId, image),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  it('resyncs a recently synced user who has no stored picture yet', async () => {
    const picture = 'https://example.com/me.png';
    const userRepo = {
      getUser: jest.fn().mockResolvedValue({
        auth0UserId,
        username: 'streamer',
        lastSyncedAt: new Date(),
        picture: null,
      }),
      updateUser: jest
        .fn()
        .mockImplementation(
          (user: Auth0UserDto): Promise<Auth0UserDto> => Promise.resolve(user),
        ),
    };
    const auth0Service = {
      getUser: jest
        .fn()
        .mockResolvedValue({ auth0UserId, username: 'streamer', picture }),
    };
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: UserRepository, useValue: userRepo },
        { provide: Auth0Service, useValue: auth0Service },
        { provide: S3Service, useValue: {} },
        { provide: ModerationRepository, useValue: {} },
      ],
    }).compile();

    const user = await module.get(UserService).getAuth0User(auth0UserId);

    expect(auth0Service.getUser).toHaveBeenCalledWith(auth0UserId);
    expect(user.picture).toBe(picture);
  });
  describe('deleted accounts', () => {
    const deletedUser = {
      auth0UserId,
      username: 'Deleted user',
      picture: null,
      deletedAt: new Date('2026-10-01'),
      // Long past the daily resync, which must not run for a deleted account.
      lastSyncedAt: new Date('2026-01-01'),
    };

    async function setup() {
      const auth0Service = { getUser: jest.fn() };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          {
            provide: UserRepository,
            useValue: { getUser: jest.fn().mockResolvedValue(deletedUser) },
          },
          { provide: Auth0Service, useValue: auth0Service },
          { provide: S3Service, useValue: {} },
          { provide: ModerationRepository, useValue: {} },
        ],
      }).compile();
      return { service: module.get(UserService), auth0Service };
    }

    it('are not resynced from Auth0, where they no longer exist', async () => {
      const { service, auth0Service } = await setup();

      await expect(service.getUser(auth0UserId)).resolves.toBe(deletedUser);
      expect(auth0Service.getUser).not.toHaveBeenCalled();
    });

    it('read as not found when someone looks up their profile', async () => {
      const { service } = await setup();

      await expect(service.getAuth0User(auth0UserId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
  describe('ages', () => {
    const now = new Date();
    const yearsAgo = (years: number, days = 0) => {
      const d = new Date(
        Date.UTC(
          now.getUTCFullYear() - years,
          now.getUTCMonth(),
          now.getUTCDate() - days,
        ),
      );
      return d.toISOString().slice(0, 10);
    };

    async function setup(user: Partial<Auth0UserDto>) {
      const userRepo = {
        getUser: jest.fn().mockResolvedValue({
          auth0UserId,
          username: 'u',
          lastSyncedAt: now,
          picture: 'p',
          ...user,
        }),
        setBirthDate: jest.fn().mockResolvedValue(undefined),
      };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: UserRepository, useValue: userRepo },
          { provide: Auth0Service, useValue: {} },
          { provide: S3Service, useValue: {} },
          { provide: ModerationRepository, useValue: {} },
        ],
      }).compile();
      return { service: module.get(UserService), userRepo };
    }

    it('stores a birth date once and returns the age', async () => {
      const { service, userRepo } = await setup({ birthDate: null });

      await expect(
        service.setBirthDate(auth0UserId, yearsAgo(20)),
      ).resolves.toBe(20);
      expect(userRepo.setBirthDate).toHaveBeenCalledWith(
        auth0UserId,
        yearsAgo(20),
      );
    });

    it('doesn’t store an under-13 birth date (the account is removed instead)', async () => {
      const { service, userRepo } = await setup({ birthDate: null });

      await expect(
        service.setBirthDate(auth0UserId, yearsAgo(12)),
      ).resolves.toBe(12);
      expect(userRepo.setBirthDate).not.toHaveBeenCalled();
    });

    it('refuses to change a birth date once set, but accepts the same one', async () => {
      const { service } = await setup({ birthDate: yearsAgo(16) });

      await expect(
        service.setBirthDate(auth0UserId, yearsAgo(16)),
      ).resolves.toBe(16);
      await expect(
        service.setBirthDate(auth0UserId, yearsAgo(19)),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects dates that aren’t real or plausible', async () => {
      const { service } = await setup({ birthDate: null });

      await expect(
        service.setBirthDate(auth0UserId, '2001-02-30'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.setBirthDate(auth0UserId, yearsAgo(-1)),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lets 18+ go live, and says why when it won’t', async () => {
      await expect(
        (await setup({ birthDate: yearsAgo(18) })).service.assertCanGoLive(
          auth0UserId,
        ),
      ).resolves.toBeUndefined();

      const tooYoung = (
        await setup({ birthDate: yearsAgo(18, -1) })
      ).service.assertCanGoLive(auth0UserId);
      await expect(tooYoung).rejects.toBeInstanceOf(ForbiddenException);
      await expect(tooYoung).rejects.toMatchObject({
        response: { code: 'too_young_to_go_live' },
      });

      const unknown = (
        await setup({ birthDate: null })
      ).service.assertCanGoLive(auth0UserId);
      await expect(unknown).rejects.toMatchObject({
        response: { code: 'birthdate_required' },
      });
    });
  });
  describe('subscription settings', () => {
    const setup = async (subscriptionPriceCents?: number) => {
      const userRepo = {
        getUser: jest.fn().mockResolvedValue({
          auth0UserId,
          username: 'streamer',
          picture: 'https://example.com/p.png',
          lastSyncedAt: new Date(),
          subscriptionPriceCents,
        }),
        setSubscriptionPrice: jest.fn().mockResolvedValue(undefined),
      };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: UserRepository, useValue: userRepo },
          { provide: Auth0Service, useValue: {} },
          { provide: S3Service, useValue: {} },
          { provide: ModerationRepository, useValue: {} },
        ],
      }).compile();
      return { service: module.get(UserService), userRepo };
    };

    it('is $4.99 until they choose', async () => {
      const { service } = await setup();
      await expect(
        service.getSubscriptionSettings(auth0UserId),
      ).resolves.toEqual({ priceCents: 499 });
    });

    it('returns their price', async () => {
      const { service } = await setup(999);
      await expect(
        service.getSubscriptionSettings(auth0UserId),
      ).resolves.toEqual({ priceCents: 999 });
    });

    it('reads a price from before the $2.99 minimum as $2.99', async () => {
      const { service } = await setup(99);
      await expect(
        service.getSubscriptionSettings(auth0UserId),
      ).resolves.toEqual({ priceCents: 299 });
    });

    it.each([299, 300, 1499, 2500, 99999])('saves %d', async (priceCents) => {
      const { service, userRepo } = await setup();
      await expect(
        service.setSubscriptionSettings(auth0UserId, { priceCents }),
      ).resolves.toEqual({ priceCents });
      expect(userRepo.setSubscriptionPrice).toHaveBeenCalledWith(
        auth0UserId,
        priceCents,
      );
    });

    it.each([
      { priceCents: 0 },
      { priceCents: 99 },
      { priceCents: 298 },
      { priceCents: 100000 },
      { priceCents: 4.99 },
      { priceCents: '499' },
      {},
      null,
    ])('refuses %j', async (body) => {
      const { service, userRepo } = await setup();
      await expect(
        service.setSubscriptionSettings(auth0UserId, body),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userRepo.setSubscriptionPrice).not.toHaveBeenCalled();
    });
  });
  describe('live settings', () => {
    const setup = async (liveAudience?: string) => {
      const userRepo = {
        getUser: jest.fn().mockResolvedValue({
          auth0UserId,
          username: 'streamer',
          picture: 'https://example.com/p.png',
          lastSyncedAt: new Date(),
          liveAudience,
        }),
        setLiveAudience: jest.fn().mockResolvedValue(undefined),
      };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: UserRepository, useValue: userRepo },
          { provide: Auth0Service, useValue: {} },
          { provide: S3Service, useValue: {} },
          { provide: ModerationRepository, useValue: {} },
        ],
      }).compile();
      return { service: module.get(UserService), userRepo };
    };

    it('is free until they choose', async () => {
      const { service } = await setup();
      await expect(service.getLiveSettings(auth0UserId)).resolves.toEqual({
        audience: 'free',
      });
    });

    it('returns their choice', async () => {
      const { service } = await setup('ticket');
      await expect(service.getLiveSettings(auth0UserId)).resolves.toEqual({
        audience: 'ticket',
      });
    });

    it('saves a new choice', async () => {
      const { service, userRepo } = await setup();
      await expect(
        service.setLiveSettings(auth0UserId, { audience: 'subscribers' }),
      ).resolves.toEqual({ audience: 'subscribers' });
      expect(userRepo.setLiveAudience).toHaveBeenCalledWith(
        auth0UserId,
        'subscribers',
      );
    });

    it.each([{ audience: 'rent_buy' }, { audience: 'private' }, {}, null])(
      'refuses %j',
      async (body) => {
        const { service, userRepo } = await setup();
        await expect(
          service.setLiveSettings(auth0UserId, body),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(userRepo.setLiveAudience).not.toHaveBeenCalled();
      },
    );
  });
  describe('getByAgoraIds', () => {
    const setup = async () => {
      const userRepo = {
        findByAgoraIds: jest.fn().mockResolvedValue([
          { auth0UserId, username: 'me', agoraUserId: 1, picture: null },
          {
            auth0UserId: 'auth0|maya',
            username: 'maya.k',
            agoraUserId: 2,
            picture: 'p',
            birthDate: '1990-01-01',
          },
          {
            auth0UserId: 'auth0|blocked',
            username: 'nope',
            agoraUserId: 3,
            picture: null,
          },
        ]),
      };
      const module = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: UserRepository, useValue: userRepo },
          { provide: Auth0Service, useValue: {} },
          { provide: S3Service, useValue: {} },
          {
            provide: ModerationRepository,
            useValue: {
              hiddenFor: () =>
                Promise.resolve({ blockedUserIds: new Set(['auth0|blocked']) }),
            },
          },
        ],
      }).compile();
      return { service: module.get(UserService), userRepo };
    };

    it('returns public profiles, without you or people you blocked', async () => {
      const { service, userRepo } = await setup();
      await expect(
        service.getByAgoraIds('1, 2,3,2', auth0UserId),
      ).resolves.toEqual([
        {
          auth0UserId: 'auth0|maya',
          username: 'maya.k',
          picture: 'p',
          agoraUserId: 2,
        },
      ]);
      expect(userRepo.findByAgoraIds).toHaveBeenCalledWith([1, 2, 3]);
    });

    it('returns nothing for no ids', async () => {
      const { service } = await setup();
      await service.getByAgoraIds('', auth0UserId);
    });

    it.each([
      '1,x',
      '0',
      '-4',
      Array.from({ length: 201 }, (_, i) => i + 1).join(','),
    ])('refuses %s', async (ids) => {
      const { service } = await setup();
      await expect(
        service.getByAgoraIds(ids, auth0UserId),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
