type MemberStatus = 'invited' | 'active' | 'suspended'
export type AdminAction =
  | 'invite'
  | 'create-review'
  | 'revoke-review'
  | 'suspend'
  | 'resume'
  | 'revoke'
  | 'expiry'
  | 'remove'

export interface MemberView {
  id: string
  email: string
  owner: boolean
  reviewer: boolean
  status: MemberStatus
  version: number
  createdAt: number
  lastLogin: number | null
  expiresAt: number | null
  sessions: number
}

export interface AuditEvent {
  action: AdminAction | 'review' | 'accept'
  email: string | null
  at: number
}

export interface AdminView {
  members: MemberView[]
  audit: AuditEvent[]
  reviewer?: { id: string; expiresAt: number | null; link?: string }
  csrf: string
  now: number
  error?: string
  message?: string
}
