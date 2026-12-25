/*
 * A media type as RFC 9110 (section 8.3.1) writes it: `type/subtype`, then
 * optional `; name=value` parameters, the value a token or a quoted string.
 * Only visible ASCII, spaces and tabs, so it's always safe in a Content-Type
 * header (Node throws ERR_INVALID_CHAR on control characters).
 */
const token = "[!#$%&'*+.^_`|~0-9A-Za-z-]+"
const quoted = '"(?:[\\t !#-\\[\\]-~]|\\\\[\\t -~])*"'
const MEDIA_TYPE = new RegExp(`^${token}/${token}(?:[ \\t]*;[ \\t]*${token}=(?:${token}|${quoted}))*$`)

/** The longest media type we keep. */
export const MEDIA_TYPE_MAX = 100

export const isMediaType = (value: string) => value.length <= MEDIA_TYPE_MAX && MEDIA_TYPE.test(value)

/** The Content-Type to send a stored file with: its own media type, or plain bytes if that isn't one. */
export const contentTypeFor = (mime: string) => (isMediaType(mime) ? mime : 'application/octet-stream')
