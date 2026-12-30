import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { FollowedUserDto, FollowStatusDto } from 'src/dto/follow.dto';
import { FollowRepository } from 'src/repositories/follow.repository';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { UserRepository } from 'src/repositories/user.repository';

/** Following people. Blocking someone ends it both ways (see ModerationService.block). */
@Injectable()
export class FollowService {
  constructor(
    private readonly followRepository: FollowRepository,
    private readonly moderationRepository: ModerationRepository,
    private readonly userRepository: UserRepository,
  ) {}

  /** `viewerId` is null signed out: then it's only the follower count. */
  async getStatus(
    viewerId: string | null,
    userId: string,
  ): Promise<FollowStatusDto> {
    await this.assertExists(userId);
    return this.status(viewerId, userId);
  }

  async follow(followerId: string, userId: string): Promise<FollowStatusDto> {
    if (followerId === userId) {
      throw new BadRequestException('You can’t follow yourself');
    }
    await this.assertExists(userId);
    // The same answer whoever did the blocking, so it doesn't give away that they blocked you.
    if (await this.moderationRepository.isBlockedBetween(followerId, userId)) {
      throw new ForbiddenException('You can’t follow this person');
    }
    await this.followRepository.follow(followerId, userId);
    return this.status(followerId, userId);
  }

  async unfollow(followerId: string, userId: string): Promise<FollowStatusDto> {
    await this.followRepository.unfollow(followerId, userId);
    return this.status(followerId, userId);
  }

  findFollowed(followerId: string): Promise<FollowedUserDto[]> {
    return this.followRepository.findFollowed(followerId);
  }

  private async status(
    viewerId: string | null,
    userId: string,
  ): Promise<FollowStatusDto> {
    const [following, followers] = await Promise.all([
      viewerId ? this.followRepository.isFollowing(viewerId, userId) : false,
      this.followRepository.countFollowers(userId),
    ]);
    return { following, followers };
  }

  private async assertExists(userId: string): Promise<void> {
    const user = await this.userRepository.getUser(userId);
    if (!user || user.deletedAt) throw new NotFoundException('User not found');
  }
}
