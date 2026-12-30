/** Where you stand with someone, and how many people follow them. */
export type FollowStatusDto = { following: boolean; followers: number };

/** Someone you follow, as listed on your profile. */
export type FollowedUserDto = {
  auth0UserId: string;
  username: string;
  picture: string | null;
};
