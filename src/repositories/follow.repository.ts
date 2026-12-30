import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { FollowedUserDto } from 'src/dto/follow.dto';
import { Follow } from 'src/entity/follow.entity';
import { User } from 'src/entity/user.entity';

@Injectable()
export class FollowRepository {
  constructor(
    @InjectRepository(Follow) private readonly followRepo: Repository<Follow>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
  ) {}

  /** Following twice is the same as once. */
  async follow(followerId: string, followedId: string): Promise<void> {
    await this.followRepo
      .createQueryBuilder()
      .insert()
      .into(Follow)
      .values({ followerId, followedId })
      .orIgnore()
      .execute();
  }

  async unfollow(followerId: string, followedId: string): Promise<void> {
    await this.followRepo.delete({ followerId, followedId });
  }

  /** Neither follows the other any more. */
  async removeBetween(a: string, b: string): Promise<void> {
    await this.followRepo.delete({ followerId: a, followedId: b });
    await this.followRepo.delete({ followerId: b, followedId: a });
  }

  isFollowing(followerId: string, followedId: string): Promise<boolean> {
    return this.followRepo.exists({ where: { followerId, followedId } });
  }

  countFollowers(followedId: string): Promise<number> {
    return this.followRepo.count({ where: { followedId } });
  }

  /** Who someone follows, newest first. */
  async findFollowed(followerId: string): Promise<FollowedUserDto[]> {
    const follows = await this.followRepo.find({
      where: { followerId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (!follows.length) return [];
    const users = await this.userRepo.find({
      where: { auth0UserId: In(follows.map((f) => f.followedId)) },
    });
    const byId = new Map(users.map((u) => [u.auth0UserId, u]));
    return follows
      .map((f) => byId.get(f.followedId))
      .filter((u): u is User => !!u && !u.deletedAt)
      .map((u) => ({
        auth0UserId: u.auth0UserId,
        username: u.username,
        picture: u.picture,
      }));
  }
}
