// The phone's stand-in for the Claude SDK (@anthropic-ai/sdk). The real one stopped the phone's Kotatsu from starting
// (its Node 18), and asking Claude for picks happens in Kotatsu on the PC, where the key is. server/ask.js answers
// with this message on the phone.
class APIError extends Error {}
class AuthenticationError extends APIError {}
class PermissionDeniedError extends APIError {}
class RateLimitError extends APIError {}
class APIConnectionError extends APIError {}

export default class Anthropic {
  static APIError = APIError
  static AuthenticationError = AuthenticationError
  static PermissionDeniedError = PermissionDeniedError
  static RateLimitError = RateLimitError
  static APIConnectionError = APIConnectionError
  constructor() { throw new Error('Asking for something to watch works in Kotatsu on your PC.') }
}
