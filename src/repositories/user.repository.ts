import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Like, Not, Repository } from 'typeorm';

import { Auth0UserDto } from 'src/dto/auth0-user.dto';
import { User } from 'src/entity/user.entity';
import { LiveAudience } from 'src/enums/live-audience.enum';

@Injectable()
export class UserRepository {
  constructor(
    @InjectRepository(User) private readonly userRepo: Repository<User>,
  ) {}

  async getUser(auth0UserId: string): Promise<Auth0UserDto | null> {
    const result = await this.userRepo.findOne({
      where: { auth0UserId },
    });

    return result ? ({ ...result } as Auth0UserDto) : null;
  }

  async getAgoraUser(agoraId: number): Promise<Auth0UserDto | null> {
    const result = await this.userRepo.findOne({
      where: { agoraUserId: agoraId },
    });

    return result ? ({ ...result } as Auth0UserDto) : null;
  }

  async createUser(user: Auth0UserDto): Promise<Auth0UserDto> {
    const existingUser = await this.getUser(user.auth0UserId);
    if (existingUser) return existingUser;
    const entity = { ...user };
    entity.lastSyncedAt = new Date();
    const newUser = this.userRepo.create(entity);
    const savedUser = await this.userRepo.save(newUser);
    return { ...savedUser };
  }

  async updateUser(user: Auth0UserDto): Promise<Auth0UserDto> {
    const patch: Partial<User> = {
      username: user.username,
      lastSyncedAt: new Date(),
    };
    if (user.picture !== undefined) patch.picture = user.picture;
    const entity = await this.userRepo.preload({
      auth0UserId: user.auth0UserId,
      ...patch,
    });
    if (!entity) {
      throw new NotFoundException(`User ${user.auth0UserId} not found`);
    }

    return this.userRepo.save(entity);
  }

  async setLiveAudience(
    auth0UserId: string,
    liveAudience: LiveAudience,
  ): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { liveAudience });
  }

  async setSubscriptionPrice(
    auth0UserId: string,
    subscriptionPriceCents: number,
  ): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { subscriptionPriceCents });
  }

  /** Everyone with a Stripe account for getting paid, for the monthly payout run. */
  async withStripeAccounts(): Promise<
    { auth0UserId: string; stripeAccountId: string }[]
  > {
    const users = await this.userRepo.find({
      select: { auth0UserId: true, stripeAccountId: true },
      where: { stripeAccountId: Not(IsNull()) },
    });
    return users.map((u) => ({
      auth0UserId: u.auth0UserId,
      stripeAccountId: u.stripeAccountId!,
    }));
  }

  async setStripeAccountId(
    auth0UserId: string,
    stripeAccountId: string | null,
  ): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { stripeAccountId });
  }

  async setStripeCustomerId(
    auth0UserId: string,
    stripeCustomerId: string | null,
  ): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { stripeCustomerId });
  }

  async setStripePrice(
    auth0UserId: string,
    price: { productId: string; priceId: string; priceCents: number },
  ): Promise<void> {
    await this.userRepo.update(
      { auth0UserId },
      {
        stripeProductId: price.productId,
        stripePriceId: price.priceId,
        stripePriceCents: price.priceCents,
      },
    );
  }

  async setBirthDate(auth0UserId: string, birthDate: string): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { birthDate });
  }

  /** Records the first time they agreed to the terms; later agreements don't move it. */
  async acceptTerms(auth0UserId: string): Promise<void> {
    await this.userRepo.update(
      { auth0UserId, termsAcceptedAt: IsNull() },
      { termsAcceptedAt: new Date() },
    );
  }

  /** Records a newly uploaded picture; a no-op for users without a local record yet. */
  async updatePicture(auth0UserId: string, picture: string): Promise<void> {
    await this.userRepo.update({ auth0UserId }, { picture });
  }

  async getUsers(): Promise<Auth0UserDto[]> {
    const users = await this.userRepo.find({ where: { deletedAt: IsNull() } });
    return users.map((user) => ({ ...user }));
  }

  async getAuth0User(auth0Id: string): Promise<Auth0UserDto | null> {
    const user = await this.userRepo.findOne({
      where: {
        auth0UserId: auth0Id,
      },
    });

    return user ? ({ ...user } as Auth0UserDto) : null;
  }

  /**
   * The (not deleted) user with exactly this username. Usernames come from Auth0, which keeps
   * them unique; should two rows ever share one, the pick is still always the same one.
   */
  async getByUsername(username: string): Promise<Auth0UserDto | null> {
    const user = await this.userRepo.findOne({
      where: { username, deletedAt: IsNull() },
      order: { auth0UserId: 'ASC' },
    });

    return user ? ({ ...user } as Auth0UserDto) : null;
  }

  /** The (not deleted) users with these Agora ids. */
  async findByAgoraIds(agoraIds: number[]): Promise<Auth0UserDto[]> {
    if (!agoraIds.length) return [];
    const users = await this.userRepo.find({
      where: { agoraUserId: In(agoraIds), deletedAt: IsNull() },
    });
    return users.map((u) => ({ ...u }));
  }

  async searchByUsername(
    query: string,
  ): Promise<{ username: string; auth0UserId: string }[]> {
    return this.userRepo.find({
      where: { username: Like(`%${query}%`), deletedAt: IsNull() },
      select: { username: true, auth0UserId: true },
    });
  }
}
