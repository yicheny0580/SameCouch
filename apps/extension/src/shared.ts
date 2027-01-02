import type { Credentials } from '@samecouch/protocol'
import type { Media, Room, Presence } from '@samecouch/protocol/messages'
import type { Candidate, DriverMessage, FrameMessage, Report } from './types'

export interface FrameAddress {
  tabId: number
  frameId: number
  documentId: string
}
export interface TabInfo {
  tabId: number
  page: string
  title: string
}
export interface Player extends FrameAddress, Candidate {
  page: string
  label: string
}
export interface Selected extends Player {
  generation: number
}
export type ChatItem = {
  from: string
  name: string
  text: string
  seq: number
  time: number
  reaction: boolean
}
export interface Resume {
  credentials: Credentials
  name: string
  room: Room
  selected?: Selected
  lastPlayer?: Player
  /** Local time of the original player loss, independent of checkpoint writes. */
  lostAt?: number
  recoverySince?: number
  offlineSince?: number
  offlineEmptySince?: number
  offset: number
  follow: boolean
  followHost?: boolean
  precise?: boolean
  chat: ChatItem[]
  updated: number
  lastServerTime?: number
}

export interface VideoPage {
  tabId: number
  /** Comparison key of the page on which the user asked to share. */
  page: string
}
export interface ToolbarClick {
  to: 'picker'
  windowId: number
  tabId: number
  readable: boolean
}
export type Intent =
  | { action: 'exit' | 'stay' }
  | { action: 'create'; name: string; video?: VideoPage }
  | { action: 'join'; name: string; value: string }
  | {
      action: 'list' | 'leave' | 'unlock-pair' | 'code' | 'cancel-code' | 'dismiss' | 'cancel-scan'
    }
  | { action: 'attach' | 'pick'; tabId: number; page?: string }
  | { action: 'share'; tabId: number; episode: number; page?: string }
  | { action: 'select'; player: string; share?: boolean; episode: number }
  | { action: 'highlight'; player?: string }
  | { action: 'reopen'; episode: number }
  | { action: 'check-video-tab'; tabId: number; episode: number; page: string; frame?: string }
  | ({ target: { episode: number; generation: number } } & (
      | { action: 'play' | 'pause' }
      | { action: 'seek' | 'rate'; value: number }
      | { action: 'skip'; value: -10 | 10 }
    ))
  | {
      action:
        | 'continue'
        | 'hold'
        | 'align'
        | 'clear-offset'
        | 'detach'
        | 'accept-next'
        | 'match-next'
        | 'decline-next'
    }
  | { action: 'offset'; value: number }
  | { action: 'set-offset'; value: number; generation: number; episode: number }
  | { action: 'match-time'; generation: number; episode: number }
  | { action: 'couch' | 'lock' | 'follow' | 'follow-host' | 'precise'; on: boolean }
  | { action: 'chat' | 'reaction' | 'name'; value: string }
export interface PanelMessage {
  to: 'sw'
  type: 'panel'
  roomId?: string
  intent: Intent
}
export type Input =
  | PanelMessage
  | { type: 'access-ready' }
  | { type: 'opened'; roomId: string; request: string; tabId?: number }
  | { type: 'follow-failed'; roomId: string; episode: number; tabId: number }
  | { type: 'restore'; sessions: Resume[] }
  | {
      type: 'tab'
      tabId: number
      event: 'reloading' | 'closed' | 'visible' | 'discarded' | 'scan'
      page?: string
      /** A failed liveness check applies only to the document we queried. */
      documentId?: string
    }
  | {
      type: 'permission'
      roomId: string
      tabId: number
      hosts: string[]
      error?: string
      documents?: string[]
    }
  | { type: 'frame'; source: FrameAddress; tab: TabInfo; message: FrameMessage }

export type ConnectionState = 'connecting' | 'online' | 'offline' | 'closed'
export interface SessionView {
  id: string
  name: string
  me: string
  host: boolean
  connection: ConnectionState
  room: Room
  current: number
  localTime?: number
  connectedAt: number
  presence: Presence
  selected?: Selected
  /** A room snapshot alone cannot establish that this browser has a playable video. */
  playbackReady: boolean
  playerState?: Report['state']
  candidates: Player[]
  scanTab?: number
  scanHosts: string[]
  searching: boolean
  picking: boolean
  sharing: boolean
  opening: boolean
  invite: string
  code?: string
  fingerprint?: string
  notice?: string
  offset: number
  manualAd: boolean
  aligning: boolean
  follow: boolean
  followHost: boolean
  precise: boolean
  syncIssue?: Report['syncIssue']
  reopenHost?: string
  accessOrigin?: string
  proposed?: Media
  alternative?: Media
  confirmedNext?: boolean
  localNext?: boolean
  waiting: boolean
  idleWarning: boolean
  chat: ChatItem[]
  detail?: string
}
export type PanelState = {
  to: 'panel'
  sessions: SessionView[]
  focus?: string
  error?: string
  pairing?: string
  busy: boolean
}
export type RouterMessage =
  | { to: 'router'; type: 'pair-failed' }
  | { to: 'router'; type: 'idle-warning'; on: boolean }
  | { to: 'router'; type: 'save'; sessions: Resume[] }
  | { to: 'router'; type: 'inject'; tabId: number; roomId: string }
  | { to: 'router'; type: 'open'; url: string; roomId: string; request: string }
  | { to: 'router'; type: 'advance'; tabId: number; previous: string; url: string; roomId: string }
  | {
      to: 'router'
      type: 'follow-host'
      tabId: number
      previous: string
      mediaId: string
      roomId: string
      episode: number
    }
  | { to: 'router'; type: 'driver'; source: FrameAddress; message: DriverMessage }
  | { to: 'router'; type: 'discovery'; tabId: number; action: 'release' | 'observe' }
export type Output = PanelState | RouterMessage

export function keyFor(p: Player) {
  return [p.tabId, p.documentId, p.videoId].join(':')
}
