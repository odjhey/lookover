import { z } from 'zod'
import { pageUrl } from './logic'
import { threadActions } from './agent-types'

export const agentCursorSchema = z.number().int().nonnegative()
const requestId = z.uuid()
export const agentScopeSchema = z.strictObject({ kind: z.enum(['workspace', 'folder']), id: z.string().regex(/^[a-zA-Z0-9-]{1,80}$/) })
export const agentNameSchema = z.string().trim().min(1).max(120)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Use a name without control characters.')
export const agentIdentitySchema = z.object({ id: requestId, name: agentNameSchema, program: agentNameSchema })
export const agentLinkSchema = z.string().trim().max(8192).transform((link, ctx) => {
  try { return pageUrl(link) } catch {
    ctx.addIssue({ code: 'custom', message: 'Use an HTTP(S) link without embedded credentials.' })
    return z.NEVER
  }
})
export const agentReplySchema = z.string().trim().min(1).max(20000)
export const findingStageSchema = z.enum(['unsent', 'sent', 'taken', 'resolved'])
const findingStateSchema = z.object({ stage: findingStageSchema, archived: z.boolean() })
const at = z.iso.datetime()
export const reviewerFindingActionSchema = z.enum(['reopen', 'takeBack', 'restore'])
const findingActorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reviewer') }), z.object({ kind: z.literal('agent'), agent: agentIdentitySchema })
])
export const findingAgentFields = {
  sentAt: at.optional(),
  takenBy: agentIdentitySchema.optional(),
  resolution: z.object({ agent: agentIdentitySchema, at, reply: agentReplySchema, link: agentLinkSchema.optional() }).optional(),
  history: z.array(z.object({
    sequence: agentCursorSchema.positive(), at, actor: findingActorSchema,
    action: z.enum(['read', 'send', 'take', 'release', 'resolve', 'archive', ...reviewerFindingActionSchema.options, ...threadActions]),
    before: findingStateSchema, after: findingStateSchema,
    reply: agentReplySchema.optional(), link: agentLinkSchema.optional()
  })).optional()
}
export const noteConflictSchema = z.strictObject({ sequence: agentCursorSchema, action: z.enum(['keep', 'reopen']) }).optional()
export const agentCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approve'), id: requestId, permission: z.enum(['read', 'manage']), scope: agentScopeSchema }),
  z.strictObject({ kind: z.literal('refuse'), id: requestId }),
  z.strictObject({ kind: z.literal('confirmArchive'), id: requestId }),
  z.strictObject({ kind: z.literal('disconnect'), id: requestId }),
  z.strictObject({ kind: z.literal('revoke'), id: requestId }),
  z.strictObject({ kind: z.literal('disconnectAll') }),
  z.strictObject({ kind: z.literal('rotate') }),
  z.strictObject({ kind: z.literal('pause'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('askBeforeArchive'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('acknowledgeLoss'), id: requestId, release: z.array(requestId) }),
  z.strictObject({ kind: z.literal('markSeen'), cursor: agentCursorSchema })
])
