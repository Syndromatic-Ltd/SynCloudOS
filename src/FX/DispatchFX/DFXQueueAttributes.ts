/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** DispatchQueue.Attributes. Members are opaque option-set values. */
export class DFXQueueAttributes {
  static readonly concurrent = new DFXQueueAttributes();
  static readonly initiallyInactive = new DFXQueueAttributes();
  /**
   * SynCloudOS: a serial queue whose worker-converted work runs on a worker of its own, outside the shared
   * pool, for the life of the queue's application. For long-running work, such as a simulation that draws
   * until told to stop, that would otherwise hold one of the shared workers. Like a thread with a run loop
   * behind a serial queue.
   */
  static readonly dedicatedThread = new DFXQueueAttributes();
  private constructor() { Object.freeze(this); }
}
Object.freeze(DFXQueueAttributes);
