import { inject, readonly, ref, shallowRef, type InjectionKey } from 'vue'
import { createGuardDomain } from '@stuhelper/sdk/domains/guard'
import { createBrowserTransport } from '@stuhelper/sdk/transport/browser'
import {
  createGuardCoordinator,
  type ChallengeProof,
  type GuardChallengeCoordinator,
} from '@stuhelper/sdk/guard'
import type { GuardPassReceipt } from '@stuhelper/sdk/validators'
import { ApiError, type GuardChallenge } from './api/errors'

export interface PendingGuardChallenge {
  challenge: GuardChallenge
  resolve: (proof: ChallengeProof | null) => void
}

export interface GuardController {
  coordinator: GuardChallengeCoordinator
  pending: ReturnType<typeof readonly<ReturnType<typeof shallowRef<PendingGuardChallenge | null>>>>
  verifying: ReturnType<typeof readonly<ReturnType<typeof ref<boolean>>>>
  lastError: ReturnType<typeof readonly<ReturnType<typeof ref<string>>>>
  submitProof: (proof: ChallengeProof) => void
  cancelChallenge: () => void
  clearError: () => void
  clearPass: () => void
}

export const guardKey: InjectionKey<GuardController> = Symbol('guard')

const terminalVerifySubcodes = new Set(['challenge_expired', 'challenge_invalid'])

function isTerminalVerifyError(err: ApiError): boolean {
  return err.status === 401 || err.code === 'unauthenticated' || err.code === 'cancelled'
    || (err.subcode !== undefined && terminalVerifySubcodes.has(err.subcode))
}

function combineSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (a && b) return AbortSignal.any([a, b])
  return a ?? b
}

/**
 * Create the Web application's Guard challenge controller backed by @stuhelper/sdk/guard.
 * Concurrent 403 challenge_required responses collapse into a single interactive challenge dialog;
 * if server verification rejects a ticket (e.g. captcha_failed, where the server releases the nonce lease),
 * the dialog remains open with an error notice so the user can obtain a fresh ticket and retry without
 * losing the suspended request queue. Cancelling at any stage (including while POST /challenges/verify is
 * in flight) immediately aborts verification and rejects queued callers with challenge_cancelled.
 */
export function createGuardController(fetcher: typeof fetch): GuardController {
  const pending = shallowRef<PendingGuardChallenge | null>(null)
  const verifying = ref(false)
  const lastError = ref('')
  let activeChallenge: GuardChallenge | null = null
  let proofResolver: ((proof: ChallengeProof | null) => void) | null = null
  let verifyAbort: AbortController | null = null
  let challengeEpoch = 0
  let activeEpoch = 0

  function awaitUserProof(challenge: GuardChallenge, signal?: AbortSignal): Promise<ChallengeProof | null> {
    if (signal?.aborted) return Promise.resolve(null)
    activeChallenge = challenge
    verifying.value = false
    return new Promise<ChallengeProof | null>((resolve) => {
      let settled = false
      const finish = (proof: ChallengeProof | null) => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        if (proofResolver === finish) proofResolver = null
        if (proof === null) {
          verifying.value = false
          if (pending.value?.challenge.nonce === challenge.nonce) {
            pending.value = null
            activeChallenge = null
          }
        } else {
          // Keep the dialog mounted in verifying state until POST /guard/challenges/verify settles.
          verifying.value = true
        }
        resolve(proof)
      }
      const onAbort = () => finish(null)
      signal?.addEventListener('abort', onAbort, { once: true })
      proofResolver = finish
      pending.value = { challenge, resolve: finish }
    })
  }

  function closeDialog(abortInFlightVerify = false) {
    if (abortInFlightVerify) {
      challengeEpoch += 1
      verifyAbort?.abort()
      verifyAbort = null
    }
    verifying.value = false
    activeChallenge = null
    pending.value = null
    const resolver = proofResolver
    proofResolver = null
    resolver?.(null)
  }

  const guard = createGuardDomain({
    transport: createBrowserTransport(fetcher),
    client: 'web',
    timeoutMs: 15_000,
  })

  const coordinator = createGuardCoordinator({
    onChallenge(challenge, signal) {
      lastError.value = ''
      challengeEpoch += 1
      activeEpoch = challengeEpoch
      return awaitUserProof(challenge, signal)
    },
    async verifyChallenge(initialInput, signal): Promise<GuardPassReceipt> {
      const epoch = activeEpoch
      let currentInput = initialInput
      for (;;) {
        if (epoch !== challengeEpoch || signal?.aborted) {
          closeDialog(false)
          throw new ApiError('challenge_cancelled', false, 403)
        }
        verifying.value = true
        const attemptController = new AbortController()
        verifyAbort = attemptController
        const combined = combineSignals(signal, attemptController.signal)
        try {
          const receipt = await guard.verifyChallenge(currentInput, combined)
          if (verifyAbort === attemptController) verifyAbort = null
          // If the user cancelled or cleared the pass while the HTTP response was in flight, never install it.
          if (epoch !== challengeEpoch || attemptController.signal.aborted || signal?.aborted) {
            throw new ApiError('challenge_cancelled', false, 403)
          }
          lastError.value = ''
          closeDialog(false)
          return receipt
        } catch (failure) {
          if (verifyAbort === attemptController) verifyAbort = null
          if (epoch !== challengeEpoch || attemptController.signal.aborted || signal?.aborted) {
            closeDialog(false)
            throw new ApiError('challenge_cancelled', false, 403)
          }
          const err = failure instanceof ApiError ? failure : new ApiError('network', true)
          const challenge = activeChallenge
          if (isTerminalVerifyError(err) || !challenge) {
            lastError.value = err.code
            closeDialog(false)
            throw err
          }
          // Non-terminal failure (e.g. captcha_failed or transient 503): keep dialog open with error for retry.
          lastError.value = err.code
          const nextProof = await awaitUserProof(challenge, signal)
          if (!nextProof || epoch !== challengeEpoch || signal?.aborted) {
            closeDialog(false)
            throw new ApiError('challenge_cancelled', false, 403)
          }
          currentInput = {
            nonce: challenge.nonce,
            ticket: nextProof.ticket,
            randstr: nextProof.randstr,
          }
        }
      }
    },
  })

  return {
    coordinator,
    pending: readonly(pending),
    verifying: readonly(verifying),
    lastError: readonly(lastError),
    submitProof(proof: ChallengeProof) {
      lastError.value = ''
      proofResolver?.(proof)
    },
    cancelChallenge() {
      lastError.value = ''
      closeDialog(true)
    },
    clearError() {
      lastError.value = ''
    },
    clearPass() {
      lastError.value = ''
      closeDialog(true)
      coordinator.clearPass()
    },
  }
}

export function useGuard(): GuardController | undefined {
  return inject(guardKey, undefined)
}
