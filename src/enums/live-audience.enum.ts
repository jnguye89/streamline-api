/**
 * Who can watch someone's lives, as they choose on their profile's Live tab (saved with the
 * account) or on the camera screen for one live. Only Private is enforced so far: the others
 * are open to everyone for now.
 */
export enum LiveAudience {
  FREE = 'free',
  FREE_ADS = 'free_ads',
  SUBSCRIBERS = 'subscribers',
  /** Pay once to get into this one live, while it's on. Its recording is saved as Private. */
  TICKET = 'ticket',
  /**
   * Only its owner: kept off the live list and not restreamed, and its recording is saved as
   * Private. Chosen for one live on the camera screen, never saved as the account's choice.
   */
  PRIVATE = 'private',
}
