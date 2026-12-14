import { ConflictError, InputError } from '../../domain/src/index.js';

const SYNTHETIC_RESPONSE = 'Job Monitor synthetic connection check.';
// Preparation only: no OAuth implementation, tokens, transport, provider imports or browser launch.
export function chatgptPreparation(platform = process.platform) {
  return { status: 'preparation-only-not-connected', appName: 'Job Monitor', use: 'personal-noncommercial-local',
    registration: 'First registration occurs during separately approved browser sign-in; no pre-issued client ID is required.',
    accountConnected: false, signInEnabled: false, inferenceEnabled: false, personalDataTransmissionEnabled: false,
    sdkInstalled: false, licenseAccepted: false, credentialProvider: platform === 'win32' ? 'windows-dpapi-current-user-synthetic-tested-separately' : 'unsupported-platform',
    sdkReview: { status: 'acquired-isolated-not-app-integrated', acquisitionApproved: true, syntheticTypesCompiled: true, revision: '0a36fefeb913055c8c7a1a29b63d82b96b2e841a',
      credentialStorage: 'blocked-pending-windows-acl-and-reparse-validation', hostIdTransmissionEnabled: false },
    credentialProviderLiveValidated: false, models: [], remainingUsage: null, resetAt: null,
    requestedScopesForFutureSignIn: ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'],
    futureDisclosures: ['During separately approved sign-in: app name, account identity and selected workspace. The pinned SDK generates a local host identifier; sending it is optional, defaults off, and is not authorized.', 'After separate request consent: only the approved request payload. No personal resume or contact details by default.'],
    blockers: ['Pinned SDK acquired and compiled in an isolated synthetic-only review folder with user permission. Not installed in the application; no legal-suitability determination or service access implied.', 'Windows credential-directory/file ACLs and ancestor-junction acceptance gaps reproduced in isolated synthetic tests. A fail-closed storage policy and atomic/replacement security validation remain required; DPAPI alone is insufficient.', 'Synthetic lifecycle probes reproduce saved sharing still enabled after remote revocation succeeds but the local disconnect commit fails. A durable cross-process disconnect fence and restart recovery are required; this does not prove a revoked token remains usable remotely.', 'Actual pinned SDK types compile with the Windows encryption adapter; isolated synthetic store tests are not production storage acceptance.', 'Obtain separate approval before browser sign-in/registration or account/host disclosure.', 'Validate returned identity, issued client ID and granted plan-usage scope; then discover account-specific models.', 'Obtain separate approval before a synthetic subscription request; personal data and background scheduling remain disabled.'],
    boundaries: ['No paid API fallback, account-cache reuse, callback listener, authorization URL, host identifier, credential file or network request is created by preparation.', 'Identity-only authorization does not permit inference. Embeddings and unattended scheduled use are not assumed supported.', 'No account is connected, so local reset/disconnect is not remote revocation.'],
    references: [
      'https://developers.openai.com/siwc/token-sharing-open-source/sign-in',
      'https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations',
      'https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery',
      'https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/docs/security.md'
    ] } as const;
}
export function denyChatGPTLiveAction(): never {
  throw new ConflictError('ChatGPT preparation only: no live runtime, sign-in or transmission consent. No request dispatched.');
}
export function syntheticPlanRequest(model: string) {
  if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,149}$/.test(model)) throw new InputError('Select a valid model slug from the authorized account catalog.');
  return { model, input: [{ role: 'user' as const, content: `Reply with exactly: ${SYNTHETIC_RESPONSE}` }],
    instructions: 'This is a synthetic connection check. Do not use tools or request personal data.', store: false as const, stream: true as const };
}
// Original offline mapping to the inspected public streamResponse options, not an SDK import or invocation.
// The pinned SDK itself adds store:false/stream:true. No onDelta means no partial output is exposed.
export function syntheticDevKitOptions(model: string) {
  const { input, instructions } = syntheticPlanRequest(model);
  return { model, input, instructions };
}
function checkedSyntheticText(text: string): string {
  if (text.length > 4000 || text.trim() !== SYNTHETIC_RESPONSE) throw new InputError('Synthetic subscription check returned unexpected or excessive text.');
  return text.trim();
}
// Accept only the pinned public method's completed result, never a session, token, event or partial callback.
export function completedSyntheticDevKitResult(result: unknown): string {
  if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length !== 1 ||
      !Object.hasOwn(result, 'text') || typeof (result as { text?: unknown }).text !== 'string') {
    throw new InputError('Invalid completed synthetic subscription result.');
  }
  return checkedSyntheticText((result as { text: string }).text);
}
export function planFailure(status: number, code?: string) {
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return { action: 'stop-until-explicit-user-retry', reason: 'usage-limit', remainingUsage: null, resetAt: null, fallback: false } as const;
  if (code === 'subscription_sharing_user_not_eligible') return { action: 'stop', reason: 'not-eligible', fallback: false } as const;
  if (status === 401) return { action: 'separate-reauthorization-required', reason: 'authorization-rejected', fallback: false } as const;
  if (code === 'subscription_sharing_usage_unavailable' || status === 503) return { action: 'explicit-later-retry', reason: 'temporarily-unavailable', fallback: false } as const;
  return { action: 'stop', reason: 'unsupported-or-failed-request', fallback: false } as const;
}
// Consumes already-decoded SDK events only. Not an SSE/HTTP/OAuth client.
export async function completedSyntheticResponse(events: AsyncIterable<unknown>): Promise<string> {
  let text = ''; let completed = false; let count = 0;
  for await (const value of events) {
    if (++count > 1000 || !value || typeof value !== 'object') throw new InputError('Invalid or excessive subscription stream.');
    const event = value as { type?: unknown; delta?: unknown; response?: { error?: { code?: unknown } }; error?: { code?: unknown } };
    if (typeof event.type !== 'string') throw new InputError('Invalid subscription stream event.');
    if (completed) throw new InputError('Unexpected event after subscription completion.');
    if (event.type === 'response.output_text.delta') {
      if (typeof event.delta !== 'string') throw new InputError('Invalid subscription text delta.');
      text += event.delta; if (text.length > 4000) throw new InputError('Synthetic subscription response limit exceeded.');
    }
    if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
      const code = event.response?.error?.code ?? event.error?.code;
      const failure = planFailure(0, typeof code === 'string' ? code : undefined);
      throw new InputError(`Subscription request did not complete: ${failure.reason}. No partial output or fallback accepted.`);
    }
    if (event.type === 'response.completed') completed = true;
  }
  if (!completed || !text.trim()) throw new InputError('Subscription stream ended without nonempty completed output.');
  return checkedSyntheticText(text);
}