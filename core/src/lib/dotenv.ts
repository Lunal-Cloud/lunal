const QUOTE_CANDIDATES = ["'", '"', '`'] as const

/**
 * Formats key/value pairs into `.env` content that round-trips cleanly
 * through `dotenv.parse`.
 */
export const toDotenv = (vars: Record<string, string>): string =>
  Object.entries(vars)
    .map(([name, value]) => {
      // Normalize Windows CRLF line endings to LF first.
      const normalized = value.replaceAll('\r\n', '\n')

      if (normalized === '') {
        return `${name}=\n`
      }

      // Plain values with no whitespace, `#`, or quote characters need no quotes.
      if (!/[\s#"'`]/.test(normalized)) {
        return `${name}=${normalized}\n`
      }

      // A lone `\r` gets normalized to `\n` by dotenv when raw; encode it as `\r`
      // inside double quotes when there is no literal `\n` sequence to protect.
      if (normalized.includes('\r') && !normalized.includes('\\n')) {
        return `${name}="${normalized.replaceAll('\r', '\\r')}"\n`
      }

      // If the value contains literal `\n` sequences, prefer `'` or `` ` ``
      // (which don't expand `\n` into newline bytes in dotenv) before `"`.
      const candidateOrder = normalized.includes('\\n')
        ? (["'", '`', '"'] as const)
        : QUOTE_CANDIDATES

      const quoteChar = candidateOrder.find((q) => !normalized.includes(q)) ?? '"'
      return `${name}=${quoteChar}${normalized}${quoteChar}\n`
    })
    .join('')