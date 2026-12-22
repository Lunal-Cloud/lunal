type ClerkErrorInfo = { code?: string; message?: string }

export const getClerkError = (error: unknown): ClerkErrorInfo => {
  if (!error || typeof error !== 'object' || !('errors' in error)) return {}
  const first = (error as { errors?: { code?: string; message?: string; longMessage?: string }[] }).errors?.[0]
  return { code: first?.code, message: first?.longMessage || first?.message }
}

export const isIdentifierNotFound = (code?: string) =>
  code === 'form_identifier_not_found' || code === 'form_password_or_identifier_incorrect'

export const isExistingIdentifier = (code?: string) =>
  code === 'form_identifier_exists' || code === 'form_identifier_exists__email_address'

export const isSessionExists = (code?: string) => code === 'session_exists'
