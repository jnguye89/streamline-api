import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, Param, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { MIN_ACCOUNT_AGE } from "src/auth/age";
import { OptionalJwtAuthGuard } from "src/auth/optional-jwt-auth.guard";
import { OptionalUser } from "src/auth/optional-user.decorator";
import { Public } from "src/auth/public.decorator";
import { User } from "src/auth/user.decorator";
import { UserModel } from "src/models/user.model";
import { AccountDeletionService } from "src/services/account-deletion.service";
import { SubscriptionsService } from "src/services/subscriptions.service";
import { PROFILE_PICTURE_MAX_BYTES, toPublicProfile, UserService } from "src/services/user.service";

@Controller('user')
export class UserController {
    private readonly logger = new Logger(UserController.name);

    constructor(
        private readonly userService: UserService,
        private readonly accountDeletionService: AccountDeletionService,
        private readonly subscriptionsService: SubscriptionsService,
    ) { }

    @Get()
    async getUsers() {
        return (await this.userService.getUsers()).map(toPublicProfile);
    }

    /**
     * A user's profile. Public, as the privacy policy says usernames and photos are; anyone
     * else gets only those, while you get your own full record (birth date, terms, ...).
     */
    @Get('auth0/:authId')
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    async getAuth0User(@OptionalUser() viewer: UserModel | null, @Param('authId') id: string) {
        const user = await this.userService.getAuth0User(id);
        return viewer?.userId === id ? user : toPublicProfile(user);
    }

    /** The profile a /profile/<username> link names: public, like the one above. */
    @Get('username/:username')
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    async getUserByUsername(@OptionalUser() viewer: UserModel | null, @Param('username') username: string) {
        const user = await this.userService.getByUsername(username);
        return viewer?.userId === user.auth0UserId ? user : toPublicProfile(user);
    }

    /** GET /user/agora?ids=1,2,3 — who's behind these Agora ids (the call lobby's online list). */
    @Get('agora')
    async getAgoraUsers(@User() user: UserModel, @Query('ids') ids: string) {
        return this.userService.getByAgoraIds(ids, user.userId);
    }

    @Get('agora/:agoraId')
    async getAgoraUser(@Param('agoraId') id: number) {
        return toPublicProfile(await this.userService.getAgoraUser(id));
    }

    /**
     * Uploads the signed-in user's profile picture (multipart, field "file") and makes it
     * their Auth0 picture. Returns the new picture URL.
     */
    @Post('picture')
    @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PROFILE_PICTURE_MAX_BYTES } }))
    async uploadPicture(@User() user: UserModel, @UploadedFile() file: Express.Multer.File) {
        return this.userService.updatePicture(user.userId, file);
    }

    /**
     * Permanently deletes the signed-in user's account: their Auth0 login, videos, likes and
     * everything else of theirs (see AccountDeletionService).
     */
    /** The signed-in user's own record, including whether they've agreed to the terms. */
    @Get('me')
    async getMe(@User() user: UserModel) {
        return this.userService.getMe(user.userId);
    }

    /**
     * Body: { birthDate: "YYYY-MM-DD" }. Under 13 isn't allowed an account: it's deleted on the
     * spot and the response is 403 with code "underage", so the app can sign them out.
     */
    @Post('me/birthdate')
    async setBirthDate(@User() user: UserModel, @Body() body: { birthDate?: unknown }) {
        const age = await this.userService.setBirthDate(user.userId, body?.birthDate);
        if (age < MIN_ACCOUNT_AGE) {
            await this.accountDeletionService.deleteAccount(user.userId);
            throw new ForbiddenException({
                statusCode: 403,
                code: 'underage',
                message: 'This account isn’t eligible and has been removed',
            });
        }
        return this.userService.getMe(user.userId);
    }

    /** Who can watch the signed-in user's lives: { audience }. */
    @Get('me/live')
    async getLiveSettings(@User() user: UserModel) {
        return this.userService.getLiveSettings(user.userId);
    }

    /**
     * Body: { audience: "free" | "free_ads" | "subscribers" | "ticket" }. Their next live goes
     * out with it; a ticketed live's recording is saved as Private.
     */
    @Put('me/live')
    async setLiveSettings(@User() user: UserModel, @Body() body: unknown) {
        return this.userService.setLiveSettings(user.userId, body);
    }

    /** The signed-in user's monthly subscription price: { priceCents }. */
    @Get('me/subscription')
    async getSubscriptionSettings(@User() user: UserModel) {
        return this.userService.getSubscriptionSettings(user.userId);
    }

    /**
     * Body: { priceCents: 299..99999 }. One price for everything their subscribers get; changing
     * it changes it everywhere. New subscribers pay it; a cut also reaches current subscribers
     * from their next renewal, while a raise leaves them at their price.
     */
    @Put('me/subscription')
    async setSubscriptionSettings(@User() user: UserModel, @Body() body: unknown) {
        const saved = await this.userService.setSubscriptionSettings(user.userId, body);
        // Not waited for: Stripe is told in the background, so saving stays quick.
        this.subscriptionsService.passOnPriceCut(user.userId).catch((e) =>
            this.logger.warn(`Couldn't pass on ${user.userId}'s price: ${e instanceof Error ? e.message : e}`),
        );
        return saved;
    }

    /** Records that the signed-in user agreed to the terms of use. */
    @Post('me/terms')
    async acceptTerms(@User() user: UserModel) {
        return this.userService.acceptTerms(user.userId);
    }

    @Delete('me')
    @HttpCode(204)
    async deleteMe(@User() user: UserModel): Promise<void> {
        await this.accountDeletionService.deleteAccount(user.userId);
    }

    @Get('search')
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    async search(@OptionalUser() viewer: UserModel | null, @Query('q') query: string) {
        return this.userService.searchUsers(query, viewer?.userId);
    }

}