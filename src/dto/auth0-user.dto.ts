import { LiveAudience } from 'src/enums/live-audience.enum';

export class Auth0UserDto {
    auth0UserId: string;
    username: string;
    picture?: string | null;
    lastSyncedAt?: Date;
    agoraUserId?: number;
    deletedAt?: Date | null;
    termsAcceptedAt?: Date | null;
    birthDate?: string | null;
    liveAudience?: LiveAudience;
    subscriptionPriceCents?: number;
    stripeAccountId?: string | null;
    stripeCustomerId?: string | null;
    stripeProductId?: string | null;
    stripePriceId?: string | null;
    stripePriceCents?: number | null;
}