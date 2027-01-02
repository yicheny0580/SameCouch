import type { SyncIssue } from '@samecouch/sync-core'

/** Wire protocol for an individual media element. No room credentials or URLs from the room. */
export interface Candidate {
  videoId: string
  mediaId: string
  score: number
  /** Can replace a working selection now. A first attachment may still need to load. */
  usable?: boolean
  duration: number
  time: number
  paused: boolean
  rate: number
  title?: string
}

export interface Report {
  videoId: string
  generation: number
  episode: number
  holdRev?: number
  /** Revision of the room clock when the local action began. */
  anchorRev?: number
  time: number
  rate: number
  state: 'ready' | 'buffering' | 'in_ad' | 'blocked' | 'ended' | 'missing'
  action?: 'play' | 'pause' | 'seek' | 'rate'
  detail?: string
  syncIssue?: SyncIssue
}

export interface DriverSync {
  to: 'driver'
  type: 'sync'
  videoId: string
  generation: number
  episode: number
  /** Signed local media seconds at wall clock 'at' (ms). Negative means wait for frame zero. */
  target: number
  /** Already included in target. A change is an intentional adjustment of this copy. */
  offset?: number
  at: number
  playing: boolean
  rate: number
  manualAd: boolean
  /** Distinguishes a fresh report from one already in transit before a hold changed. */
  holdRev?: number
  /** The room clock is stopped solely for an ad while play is still intended. */
  adWait?: boolean
  anchorRev: number
  control: boolean
  seekRev: number
  precise?: boolean
  /** One explicit jump to the current room time on this player only. */
  matchTime?: boolean
  /** A panel Play must start this copy before it can start another viewer. */
  startHere?: boolean
}
export type DriverMessage =
  | DriverSync
  | { to: 'driver'; type: 'highlight'; videoId?: string }
  | { to: 'driver'; type: 'scan' }
  | { to: 'driver'; type: 'release' }
  | { to: 'driver'; type: 'observe' }
  | { to: 'driver'; type: 'unbind'; pause?: boolean; videoId?: string; generation?: number }

export type FrameMessage =
  | ({ to: 'sw'; type: 'report' } & Report)
  | { to: 'sw'; type: 'candidates'; videos: Candidate[] }
  | { to: 'sw'; type: 'rescan' }
