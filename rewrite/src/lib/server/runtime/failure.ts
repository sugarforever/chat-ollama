// Classify a failed run from the persisted failure detail so the browser can show an
// actionable message instead of the generic authentication hint.
//
// Providers report exhausted credits with different shapes; MiniMax answers HTTP 402 with
// `{"type":"insufficient_balance_error","code":1008,...}`. pi-ai composes the upstream status
// and body into the failure detail (`"402: {...}"`), and that string is all we classify here.
// Only a fixed category crosses the wire — the upstream text itself must stay server-side
// because it may carry request IDs, keys, or provider internals.
export type FailureCategory = "insufficient_balance";
// Billing wording used by OpenAI-compatible gateways when an account cannot pay for a request.
const BALANCE_TEXT = /insufficient[_\s-]?(?:balance|quota|credits?)|out of (?:credits|balance)|(?:balance|quota|credits?)[_\s-]?(?:exhausted|depleted)/i;
// MiniMax returns code 1008 for an empty balance, sometimes without readable wording.
const BALANCE_CODE = /"?(?:code|error_code|status_code)"?\s*[:=]\s*"?1008\b/i;
// HTTP 402 means the request was refused for payment, whatever the provider calls it.
// Only a real status position counts: pi-ai writes `"402: <body>"` or
// `"<Provider> API error (402): <body>"`, and some SDKs prefix the status as
// `"Error code: 402 - <body>"`. A stray 402 inside a request ID or body (for example
// `"500: {\"request_id\":\"abc402def\"}"`) must not classify as billing.
const PAYMENT_REQUIRED = /^(?:402(?:\s|:|$)|[\w .-]* ?API error \(402\):|Error code: 402\b)/i;
export function failureCategory(detail: unknown): FailureCategory | undefined {
  if (typeof detail !== "string" || !detail) return undefined;
  if (BALANCE_TEXT.test(detail) || BALANCE_CODE.test(detail) || PAYMENT_REQUIRED.test(detail)) return "insufficient_balance";
  return undefined;
}
