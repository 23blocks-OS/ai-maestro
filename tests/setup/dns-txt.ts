/**
 * Federation provider-key checks ask DNS for `_amp._tcp.<domain>` TXT records. No test may depend on the
 * network for that: every domain answers "no TXT records" unless a test stubs dns.promises.resolveTxt itself.
 */
import dns from 'dns'

dns.promises.resolveTxt = async () => {
  throw Object.assign(new Error('queryTxt ENODATA (test default)'), { code: 'ENODATA' })
}
