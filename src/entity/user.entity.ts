import { Column, Entity, OneToMany, OneToOne, PrimaryColumn } from "typeorm";
import { Thread } from "./thread.entity";
import { Stream } from "./stream.entity";
import { AgoraStream } from "./agora-stream.entity";
import { LiveAudience } from "src/enums/live-audience.enum";

@Entity()
export class User {
    @PrimaryColumn({ name: "auth0_user_id", type: "varchar", length: 128 })
    auth0UserId!: string;

    @Column({ name: "agora_user_id", type: "int" })
    agoraUserId!: number;

    @Column({ name: "username", type: "varchar", length: 256 })
    username!: string;

    /** Profile picture URL, mirrored from Auth0 so other users can be shown with it. */
    @Column({ name: "picture", type: "varchar", length: 1024, nullable: true })
    picture!: string | null;

    @Column({ name: "last_synced_at", type: "timestamp", nullable: true })
    lastSyncedAt!: Date;

    /**
     * When the account was deleted. The row stays, renamed "Deleted user" with no picture,
     * because other people's chess games still point at it; everything else of theirs is gone.
     */
    @Column({ name: "deleted_at", type: "timestamp", nullable: true })
    deletedAt!: Date | null;

    /**
     * Date of birth (YYYY-MM-DD), asked once after sign-up. Accounts need 13+, and going live
     * needs 18+. Kept as a date rather than a yes/no so someone can go live once they turn 18.
     */
    @Column({ name: "birth_date", type: "date", nullable: true })
    birthDate!: string | null;

    /** When they agreed to the terms of use, which the apps ask for before someone first posts. */
    @Column({ name: "terms_accepted_at", type: "timestamp", nullable: true })
    termsAcceptedAt!: Date | null;

    /** Who can watch their lives, from their profile's Live tab. Each live takes it as it starts. */
    @Column({
        name: "live_audience",
        type: "enum",
        enum: LiveAudience,
        default: LiveAudience.FREE,
    })
    liveAudience!: LiveAudience;

    /**
     * Their one monthly subscription price, in US cents (499 is $4.99): what subscribers pay for
     * their Subscribers videos, Subscribers lives and Subscribers-only channel.
     */
    @Column({ name: "subscription_price_cents", type: "int", default: 499 })
    subscriptionPriceCents!: number;

    /** Their Stripe Connect account (acct_...), once they've started signing up to get paid. */
    @Column({ name: "stripe_account_id", type: "varchar", length: 255, nullable: true })
    stripeAccountId!: string | null;

    /** Their Stripe customer (cus_...), once they've subscribed to someone: reused each time. */
    @Column({ name: "stripe_customer_id", type: "varchar", length: 255, nullable: true })
    stripeCustomerId!: string | null;

    /** The Stripe product their subscribers pay for (prod_...), made at the first checkout. */
    @Column({ name: "stripe_product_id", type: "varchar", length: 255, nullable: true })
    stripeProductId!: string | null;

    /**
     * The Stripe price new subscribers pay (price_...) and its amount in cents. A new one is
     * made when subscriptionPriceCents no longer matches; people already subscribed stay on
     * the price they signed up at.
     */
    @Column({ name: "stripe_price_id", type: "varchar", length: 255, nullable: true })
    stripePriceId!: string | null;

    @Column({ name: "stripe_price_cents", type: "int", nullable: true })
    stripePriceCents!: number | null;

    @OneToMany(() => Thread, (t) => t.user)
    threads!: Thread[];

    @OneToOne(() => Stream, (s) => s.user)
    stream!: Stream | null;

    @OneToMany(() => AgoraStream, (s) => s.user)
    streams!: AgoraStream[];
}