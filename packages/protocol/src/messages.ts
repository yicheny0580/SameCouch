import { z } from 'zod'

// Validate decrypted payloads too. An invite grants participation, not trust in arbitrary data.
const peerId = z.string().regex(/^[a-zA-Z0-9_-]{22}$/)
const seq = z.int().nonnegative()
const seconds = z.number().min(0).max(1e8)
const speed = z.number().min(0.1).max(16)
const encodedSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
const id = z
  .string()
  .min(1)
  .max(1204)
  .refine((value) => encodedSize(value) <= 1240)
const mediaUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!value) return true
    const url = URL.parse(value)
    return (
      !!url &&
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hash
    )
  })
export const mediaSchema = z
  .object({
    mediaId: id,
    mediaUrl,
    title: z.string().max(160),
    duration: seconds,
  })
  .refine((value) => encodedSize(value) <= 3900)
// A joining viewer must receive a bounded snapshot even when every connected viewer
// and every recently disconnected viewer proposed a different long URL.
const proposalSchema = mediaSchema.refine((value) => encodedSize(value) <= 1400)
export function proposalFor(media: Media): Media {
  if (encodedSize(media) <= 1400) return media
  // For long URLs the canonical media ID already includes the complete page location.
  const compact = { ...media, mediaUrl: '' }
  if (encodedSize(compact) <= 1400) return compact
  return { ...compact, title: 'Next episode' }
}
const anchorSchema = mediaSchema.safeExtend({
  rev: seq,
  playing: z.boolean(),
  rate: speed,
  anchorMediaTime: seconds,
  anchorServerTime: seq,
  updatedBy: peerId,
})
const state = z.enum([
  'waiting',
  'ready',
  'buffering',
  'blocked',
  'in_ad',
  'missing',
  'away',
  'ended',
  'preparing',
])
const name = z.string().trim().min(1).max(32)
const participantSchema = z.object({
  name,
  host: z.boolean(),
  state,
  since: seq,
  next: proposalSchema.nullable(),
})
export const roomSchema = z.object({
  rev: seq,
  episode: seq,
  seekRev: seq,
  anchor: anchorSchema.nullable(),
  locked: z.boolean(),
  couch: z.boolean(),
  intent: z.boolean(),
  hostAbsentSince: seq.optional(),
  emptySince: seq.nullable(),
  idleSince: seq.optional(),
  members: z.record(peerId, participantSchema).refine((value) => Object.keys(value).length <= 16),
})
const episode = { episode: seq }
export const operationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hello'), name }),
  z.object({ kind: z.literal('leave') }),
  z.object({ kind: z.literal('stay') }),
  z.object({ kind: z.literal('depart'), id: peerId }),
  z.object({ kind: z.literal('presence'), ...episode, state }),
  z.object({ kind: z.literal('next'), ...episode, media: proposalSchema.nullable() }),
  z.object({
    kind: z.literal('media'),
    ...episode,
    media: mediaSchema,
    position: seconds,
    rate: speed,
    playing: z.boolean(),
  }),
  z.object({ kind: z.literal('advance'), ...episode, mediaId: id }),
  z.object({ kind: z.literal('lock'), enabled: z.boolean() }),
  z.object({ kind: z.literal('couch'), enabled: z.boolean() }),
  z.object({ kind: z.literal('play'), ...episode }),
  z.object({
    kind: z.literal('pause'),
    ...episode,
    // A click in the video has a stopped frame. A panel command has only the room clock.
    frame: z.object({ anchorRev: seq, position: seconds }).optional(),
  }),
  z.object({ kind: z.literal('continue'), ...episode }),
  z.object({ kind: z.literal('seek'), ...episode, position: seconds }),
  z.object({ kind: z.literal('skip'), ...episode, delta: z.literal([-10, 10]) }),
  z.object({ kind: z.literal('rate'), ...episode, rate: speed }),
])
export const reactions = ['❤️', '😂', '👏', '😮', '😭', '🔥'] as const
export const payloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('op'), id: z.uuid(), op: operationSchema, sentAt: seq.optional() }),
  z.object({ type: z.literal('request'), token: z.uuid(), knownRev: seq.optional() }),
  z.object({ type: z.literal('snapshot'), token: z.uuid(), room: roomSchema }),
  z.object({ type: z.literal('chat'), name, text: z.string().trim().min(1).max(500) }),
  z.object({ type: z.literal('reaction'), name, text: z.enum(reactions) }),
])

export type Payload = z.infer<typeof payloadSchema>
export type Operation = z.infer<typeof operationSchema>
export type Media = z.infer<typeof mediaSchema>
export type PlaybackAnchor = z.infer<typeof anchorSchema>
export type Room = z.infer<typeof roomSchema>
export type Member = z.infer<typeof participantSchema>
export type Presence = Member['state']
