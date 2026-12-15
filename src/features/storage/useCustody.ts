import { computed, nextTick, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue';
import { useMutation as useTanstackMutation, useQueryClient } from '@tanstack/vue-query';
import { CustodyError, parseCustodyBinding, type CustodyBinding, type CustodyClient, type CustodyPage, type CustodyPolicy, type CustodyRequest } from '@stuhelper/sdk/domains/storage';
import { queryKeys, staleTimes } from '@stuhelper/sdk/query-keys';
import { ApiError } from '../../shared/api/errors';
import { useScopedQuery } from '../../shared/composables/async';
import { UNDEFINED_DATA, useQueryScope } from '../../shared/query';
import { custodyWriteTimeoutCeilingMs, useCustodyClient } from '../../shared/session';
import { pollDelays } from './polling';

function isDenied(error: unknown): error is CustodyError {
  return error instanceof CustodyError && (error.code === 'forbidden' || error.code === 'unauthenticated');
}

async function withTimeout<T>(
  parent: AbortSignal | undefined,
  ms: number,
  uncertainOnTimeout: boolean,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    const result = await run(controller.signal);
    if (timedOut) throw new CustodyError('network', uncertainOnTimeout);
    return result;
  } catch (failure) {
    if (timedOut) throw new CustodyError('network', uncertainOnTimeout);
    throw failure;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', onParentAbort);
  }
}

export function useCustody(admin = false, api: CustodyClient = useCustodyClient()) {
  const queryClient = useQueryClient();
  const scope = useQueryScope();
  const cursor = ref('');
  const error = shallowRef<CustodyError['code'] | 'not_found' | null>(null);
  const recovery = shallowRef<{ key: string; item?: CustodyBinding; withdrawID?: string } | null>(null);
  const denied = ref(false);
  const disposed = ref(false);
  const foregroundLoading = ref(false);
  const recoveringLookup = ref(false);
  const pollStep = ref(0);
  let listHasData = false;
  let writeController: AbortController | undefined;
  let lookupController: AbortController | undefined;

  const listKey = computed(() => queryKeys.storage.custody(scope.value, { admin, cursor: cursor.value }));
  const policyKey = computed(() => queryKeys.storage.custody(scope.value, { kind: 'policy' }));

  function handleFailure(e: unknown) {
    error.value = e instanceof CustodyError ? e.code : 'network';
    if (error.value === 'forbidden' || error.value === 'unauthenticated') {
      denied.value = true;
      listHasData = false;
      recovery.value = null;
      void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
      queryClient.setQueryData(listKey.value, UNDEFINED_DATA);
    }
  }

  const writeMutation = useTanstackMutation<CustodyBinding, unknown, (signal: AbortSignal) => Promise<CustodyBinding>>({
    mutationFn: async (run) => {
      const controller = new AbortController();
      writeController = controller;
      try {
        return await withTimeout(controller.signal, custodyWriteTimeoutCeilingMs, true, run);
      } finally {
        if (writeController === controller) writeController = undefined;
      }
    },
    retry: false,
    gcTime: 0,
    networkMode: 'always',
  });

  const pollInterval = computed<number | false | ((query: { state: { data: CustodyPage | undefined; status: string } }) => number | false | undefined)>(() => {
    if (disposed.value || denied.value || writeMutation.isPending.value || foregroundLoading.value || recoveringLookup.value || Boolean(recovery.value)) {
      return false;
    }
    const delay = pollDelays[pollStep.value];
    return (query) => {
      const page = query.state.data;
      if (!page || page === (UNDEFINED_DATA as unknown as CustodyPage) || !page.items.some((item) => item.state === 'pending')) {
        return false;
      }
      return delay;
    };
  });

  const listQuery = useScopedQuery<CustodyPage>(
    (s) => queryKeys.storage.custody(s, { admin, cursor: cursor.value }),
    async (signal) => {
      const key = listKey.value;
      const existing = queryClient.getQueryData<CustodyPage | typeof UNDEFINED_DATA>(key);
      const cached = existing && existing !== UNDEFINED_DATA ? existing : undefined;
      const isPoll = listHasData && !foregroundLoading.value && cached !== undefined;
      if (isPoll && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        pollStep.value = Math.min(pollStep.value + 1, pollDelays.length - 1);
        return cached;
      }
      try {
        const page = await withTimeout(signal, 10_000, false, (s) => api.list(s, cursor.value, admin));
        if (!signal.aborted && !disposed.value) {
          error.value = null;
          denied.value = false;
          listHasData = true;
          pollStep.value = isPoll ? Math.min(pollStep.value + 1, pollDelays.length - 1) : 0;
        }
        return page;
      } catch (failure) {
        if (signal.aborted || disposed.value) throw failure;
        if (isDenied(failure)) {
          handleFailure(failure);
          throw failure;
        }
        if (isPoll && cached) {
          pollStep.value = Math.min(pollStep.value + 1, pollDelays.length - 1);
          return cached;
        }
        listHasData = false;
        handleFailure(failure);
        throw failure;
      }
    },
    {
      staleTime: staleTimes.sensitive,
      refetchIntervalInBackground: true,
      refetchInterval: pollInterval,
    },
  );

  const policyQuery = useScopedQuery<CustodyPolicy>(
    (s) => queryKeys.storage.custody(s, { kind: 'policy' }),
    async (signal) => {
      try {
        return await withTimeout(signal, 10_000, false, (s) => api.policy(s));
      } catch (failure) {
        if (!signal.aborted && !disposed.value && !error.value) {
          handleFailure(failure);
        }
        throw failure;
      }
    },
    {
      enabled: () => !admin,
      staleTime: staleTimes.feed,
    },
  );

  watch(recovery, (value) => {
    if (value) {
      void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
    } else {
      pollStep.value = 0;
    }
  }, { flush: 'sync' });

  const data = computed<CustodyPage | null>(() => {
    if (disposed.value || denied.value || foregroundLoading.value) return null;
    return listQuery.data.value ?? null;
  });

  const policy = computed<CustodyPolicy | null>(() => {
    if (admin || disposed.value || foregroundLoading.value) return null;
    return policyQuery.data.value ?? null;
  });

  const loading = computed(() => {
    if (disposed.value) return false;
    if (foregroundLoading.value || recoveringLookup.value) return true;
    return listQuery.status.value === 'loading' || (!admin && policyQuery.status.value === 'loading');
  });

  const sending = computed(() => writeMutation.isPending.value);

  async function reload(after = cursor.value) {
    if (disposed.value || sending.value) return;
    const prevListKey = listKey.value;
    const listChanged = after !== cursor.value;
    void queryClient.cancelQueries({ queryKey: prevListKey, exact: true });
    if (!admin) void queryClient.cancelQueries({ queryKey: policyKey.value, exact: true });

    foregroundLoading.value = true;
    listHasData = false;
    pollStep.value = 0;
    denied.value = false;
    error.value = null;
    cursor.value = after;

    try {
      const listTask = (async () => {
        if (listChanged) {
          await nextTick();
          const live = queryClient.getQueryCache().find({ queryKey: listKey.value, exact: true });
          if (live && live.state.fetchStatus === 'fetching') {
            await live.promise?.catch(() => undefined);
            return;
          }
        }
        await listQuery.reload();
      })();
      await Promise.all([listTask, admin ? Promise.resolve() : policyQuery.reload()]);
    } finally {
      if (!disposed.value) foregroundLoading.value = false;
    }
  }

  async function mutation(
    run: (signal: AbortSignal) => Promise<CustodyBinding>,
    pending: { key: string; item?: CustodyBinding; withdrawID?: string },
  ) {
    if (sending.value || disposed.value || !data.value) return;
    void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
    error.value = null;
    recovery.value = pending;
    let succeeded = false;
    try {
      await writeMutation.mutateAsync(run);
      if (!disposed.value) {
        recovery.value = null;
        succeeded = true;
      }
    } catch (e) {
      if (!disposed.value) {
        handleFailure(e);
        if (e instanceof CustodyError && !e.uncertain) recovery.value = null;
      }
    }
    if (succeeded && !disposed.value && !error.value) {
      await reload();
    }
  }

  async function submit(body: CustodyRequest, item?: CustodyBinding) {
    if (admin || recovery.value || loading.value || !policy.value) return;
    const key = crypto.randomUUID();
    // The callback is discarded when the request settles. Recovery retains only
    // identifiers, never a credential-bearing request snapshot.
    await mutation((signal) => api.submit(key, body, signal, item?.id), { key });
  }

  async function resume(item: CustodyBinding) {
    if (recovery.value || loading.value) return;
    const snapshot = parseCustodyBinding(item);
    await mutation((signal) => api.resume(snapshot, signal, admin), { key: snapshot.request_id, item: snapshot });
  }

  async function withdraw(item: CustodyBinding) {
    if (admin || !item.can_withdraw || recovery.value || loading.value) return;
    const key = crypto.randomUUID();
    await mutation((signal) => api.remove(item.id, key, signal), { key, withdrawID: item.id });
  }

  async function recover() {
    const pending = recovery.value;
    if (!pending || sending.value || disposed.value) return;
    const id = pending.withdrawID;
    if (id) {
      await mutation((signal) => api.remove(id, pending.key, signal), pending);
      return;
    }
    if (pending.item) {
      await mutation((signal) => api.resume(pending.item!, signal, admin), pending);
      return;
    }
    const controller = new AbortController();
    lookupController = controller;
    recoveringLookup.value = true;
    error.value = null;
    let shouldReload = false;
    try {
      await withTimeout(controller.signal, 10_000, false, (signal) => api.requestStatus(pending.key, signal));
      if (!disposed.value && lookupController === controller) {
        recovery.value = null;
        shouldReload = true;
      }
    } catch (e) {
      if (disposed.value || lookupController !== controller) return;
      if ((e instanceof CustodyError && e.code === 'not_found') || (e instanceof ApiError && e.status === 404)) {
        recovery.value = null;
        error.value = 'not_found';
      } else if (e instanceof ApiError && e.denied) {
        handleFailure(new CustodyError(e.status === 401 ? 'unauthenticated' : 'forbidden'));
      } else {
        handleFailure(e);
      }
    } finally {
      if (lookupController === controller) {
        lookupController = undefined;
        if (!disposed.value) recoveringLookup.value = false;
      }
    }
    if (shouldReload && !disposed.value && !error.value) {
      await reload();
    }
  }

  onScopeDispose(() => {
    disposed.value = true;
    writeController?.abort();
    lookupController?.abort();
    recovery.value = null;
    void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
    void queryClient.cancelQueries({ queryKey: policyKey.value, exact: true });
  });

  return {
    data: readonly(data),
    policy: readonly(policy),
    loading: readonly(loading),
    sending: readonly(sending),
    error: readonly(error),
    recovery: readonly(recovery),
    reload,
    submit,
    resume,
    recover,
    withdraw,
  };
}
