import { describe, it, expect } from 'vitest'
import { avatarForImportedId } from '@/services/agents-transfer-service'

describe('avatarForImportedId', () => {
  it('points an uploaded avatar at the new id', () => {
    expect(avatarForImportedId('/api/agents/old-1/avatar?v=123', 'old-1', 'new-2')).toBe('/api/agents/new-2/avatar?v=123')
    expect(avatarForImportedId('/api/agents/old-1/avatar', 'old-1', 'new-2')).toBe('/api/agents/new-2/avatar')
  })
  it('leaves built-in avatars, other agents\' paths and same-id imports alone', () => {
    expect(avatarForImportedId('/avatars/men_01.png', 'old-1', 'new-2')).toBe('/avatars/men_01.png')
    expect(avatarForImportedId('/api/agents/old-10/avatar?v=1', 'old-1', 'new-2')).toBe('/api/agents/old-10/avatar?v=1')
    expect(avatarForImportedId('/api/agents/old-1/avatar?v=1', 'old-1', 'old-1')).toBe('/api/agents/old-1/avatar?v=1')
    expect(avatarForImportedId(undefined, 'old-1', 'new-2')).toBeUndefined()
  })
})
