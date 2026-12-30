import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { FollowService } from './follow.service';

const me = 'auth0|me';
const them = 'auth0|them';
const gone = 'auth0|gone';

function setUp(options: { blocked?: boolean } = {}) {
  const follows = new Set<string>();
  const key = (a: string, b: string) => `${a}>${b}`;
  const followRepository = {
    follow: jest.fn((a: string, b: string) => {
      follows.add(key(a, b));
      return Promise.resolve();
    }),
    unfollow: jest.fn((a: string, b: string) => {
      follows.delete(key(a, b));
      return Promise.resolve();
    }),
    isFollowing: jest.fn((a: string, b: string) =>
      Promise.resolve(follows.has(key(a, b))),
    ),
    countFollowers: jest.fn((b: string) =>
      Promise.resolve([...follows].filter((k) => k.endsWith(`>${b}`)).length),
    ),
  };
  const moderationRepository = {
    isBlockedBetween: jest.fn(() => Promise.resolve(!!options.blocked)),
  };
  const userRepository = {
    getUser: jest.fn((id: string) =>
      Promise.resolve(
        id === them
          ? { auth0UserId: id, deletedAt: null }
          : id === gone
            ? { auth0UserId: id, deletedAt: new Date() }
            : null,
      ),
    ),
  };
  const service = new FollowService(
    followRepository as never,
    moderationRepository as never,
    userRepository as never,
  );
  return { service, followRepository };
}

describe('FollowService', () => {
  it('follows, once however often it is asked, and unfollows', async () => {
    const { service } = setUp();

    await service.follow(me, them);
    expect(await service.follow(me, them)).toEqual({
      following: true,
      followers: 1,
    });
    expect(await service.unfollow(me, them)).toEqual({
      following: false,
      followers: 0,
    });
  });

  it('gives someone signed out only the count', async () => {
    const { service, followRepository } = setUp();
    await service.follow(me, them);

    expect(await service.getStatus(null, them)).toEqual({
      following: false,
      followers: 1,
    });
    expect(followRepository.isFollowing).toHaveBeenCalledTimes(1); // from follow() above
  });

  it('refuses to follow yourself', async () => {
    const { service } = setUp();
    await expect(service.follow(me, me)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([gone, 'auth0|nobody'])('has no such person: %s', async (id) => {
    const { service, followRepository } = setUp();
    await expect(service.follow(me, id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.getStatus(me, id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(followRepository.follow).not.toHaveBeenCalled();
  });

  it('refuses when either has blocked the other', async () => {
    const { service, followRepository } = setUp({ blocked: true });
    await expect(service.follow(me, them)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(followRepository.follow).not.toHaveBeenCalled();
  });
});
