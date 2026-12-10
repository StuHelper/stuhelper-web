import { computed, nextTick, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue';
import { useMutation as useTanstackMutation, useQueryClient } from '@tanstack/vue-query';
import { ContributionError, type Candidates, type Contribution, type ContributionClient, type Operation, type Page, type Policy, type Statistics } from '@stuhelper/sdk/domains/storage';
import { queryKeys, staleTimes } from '@stuhelper/sdk/query-keys';
import { UNDEFINED_DATA, useScopedQuery } from '../../shared/composables/async';
import { useQueryScope } from '../../shared/query';
import { useSdk } from '../../shared/session';
import { pollDelays } from './polling';

// Accepted commands are applied by a background job. A contribution is still changing while it has not
// reached its desired state or applied the latest storage control. Blocked and exited items wait for the owner.
const changing = (item: Contribution) =>
  item.state !== 'blocked' && item.state !== 'exited' && (item.state !== item.desired_state || item.applied_revision < item.control_revision);

function isDenied(error: unknown): error is ContributionError {
  return error instanceof ContributionError && (error.code === 'forbidden' || error.code === 'unauthenticated');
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
    if (timedOut) throw new ContributionError('network', uncertainOnTimeout);
    return result;
  } catch (failure) {
    if (timedOut) throw new ContributionError('network', uncertainOnTimeout);
    throw failure;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', onParentAbort);
  }
}

export function useContributions(admin = false, api: ContributionClient = useSdk().storage.contributions) {
  const queryClient = useQueryClient();
  const scope = useQueryScope();
  const cursor = ref('');
  const optionCursor = ref('');
  const pending = shallowRef<Operation | null>(null);
  const uncertain = shallowRef(false);
  const completed = shallowRef<'accepted' | 'labelSaved' | null>(null);
  const error = shallowRef<ContributionError['code'] | null>(null);
  const publicError = shallowRef<ContributionError['code'] | null>(null);
  // The server's specific reason for a rejected write, e.g. a limit above the provider's free space.
  const errorDetail = shallowRef<ContributionError['detailCode'] | null>(null);
  const denied = ref(false);
  const disposed = ref(false);
  const foregroundLoading = ref(false);
  const pollStep = ref(0);
  const lastPublic = shallowRef<{ policy: Policy; statistics: Statistics } | null>(null);
  let listHasData = false;
  let writeController: AbortController | undefined;

  const listKey = computed(() => queryKeys.storage.contributions(scope.value, { admin, cursor: cursor.value }));
  const optionsKey = computed(() => queryKeys.storage.contributions(scope.value, { kind: 'options', cursor: optionCursor.value }));
  const publicKey = computed(() => queryKeys.storage.contributions(scope.value, { kind: 'public' }));

  const executeMutation = useTanstackMutation<void, unknown, Operation>({
    mutationFn: async (operation) => {
      const controller = new AbortController();
      writeController = controller;
      try {
        await withTimeout(controller.signal, 10_000, true, (signal) => api.execute(operation, signal));
      } finally {
        if (writeController === controller) writeController = undefined;
      }
    },
    retry: false,
    gcTime: 0,
    networkMode: 'always',
  });

  const pollInterval = computed<number | false | ((query: { state: { data: Page | undefined; status: string } }) => number | false | undefined)>(() => {
    if (disposed.value || denied.value || pending.value || executeMutation.isPending.value || foregroundLoading.value) {
      return false;
    }
    const delay = pollDelays[pollStep.value];
    return (query) => {
      const page = query.state.data;
      if (!page || page === (UNDEFINED_DATA as unknown as Page) || !page.items.some(changing)) {
        return false;
      }
      return delay;
    };
  });

  const listQuery = useScopedQuery<Page>(
    (s) => queryKeys.storage.contributions(s, { admin, cursor: cursor.value }),
    async (signal) => {
      const key = listKey.value;
      const existing = queryClient.getQueryData<Page | typeof UNDEFINED_DATA>(key);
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
        const code = failure instanceof ContributionError ? failure.code : 'network';
        if (isDenied(failure)) {
          denied.value = true;
          listHasData = false;
          error.value = code;
          void queryClient.cancelQueries({ queryKey: optionsKey.value, exact: true });
          queryClient.setQueryData(optionsKey.value, UNDEFINED_DATA);
          throw failure;
        }
        if (isPoll && cached) {
          pollStep.value = Math.min(pollStep.value + 1, pollDelays.length - 1);
          return cached;
        }
        listHasData = false;
        error.value = code;
        throw failure;
      }
    },
    {
      enabled: () => !denied.value,
      staleTime: staleTimes.sensitive,
      refetchIntervalInBackground: true,
      refetchInterval: pollInterval,
    },
  );

  const optionsQuery = useScopedQuery<Candidates>(
    (s) => queryKeys.storage.contributions(s, { kind: 'options', cursor: optionCursor.value }),
    async (signal) => {
      try {
        return await withTimeout(signal, 10_000, false, (s) => api.options(s, optionCursor.value));
      } catch (failure) {
        if (!signal.aborted && !disposed.value) {
          const code = failure instanceof ContributionError ? failure.code : 'network';
          if (isDenied(failure)) denied.value = true;
          if (!error.value) error.value = code;
        }
        throw failure;
      }
    },
    {
      enabled: () => !admin && !denied.value,
      staleTime: staleTimes.sensitive,
    },
  );

  const publicQuery = useScopedQuery<{ policy: Policy; statistics: Statistics }>(
    (s) => queryKeys.storage.contributions(s, { kind: 'public' }),
    async (signal) => {
      try {
        const [p, s] = await withTimeout(signal, 10_000, false, (sig) => Promise.all([api.policy(sig), api.statistics(sig)]));
        const value = { policy: p, statistics: s };
        if (!signal.aborted && !disposed.value) {
          publicError.value = null;
          lastPublic.value = value;
        }
        return value;
      } catch (failure) {
        if (!signal.aborted && !disposed.value) {
          publicError.value = failure instanceof ContributionError ? failure.code : 'network';
          lastPublic.value = null;
        }
        throw failure;
      }
    },
    {
      enabled: () => !admin,
      staleTime: staleTimes.feed,
    },
  );

  watch(pending, (value) => {
    if (value) {
      // Cancel any in-flight background poll synchronously when entering confirmation.
      void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
    } else {
      pollStep.value = 0;
    }
  }, { flush: 'sync' });

  const data = computed<Page | null>(() => {
    if (disposed.value || denied.value || foregroundLoading.value) return null;
    return listQuery.data.value ?? null;
  });

  const options = computed<Candidates | null>(() => {
    if (admin || disposed.value || denied.value || foregroundLoading.value) return null;
    return optionsQuery.data.value ?? null;
  });

  const policy = computed<Policy | null>(() => {
    if (admin || disposed.value || foregroundLoading.value) return null;
    return publicQuery.data.value?.policy ?? lastPublic.value?.policy ?? null;
  });

  const statistics = computed<Statistics | null>(() => {
    if (admin || disposed.value || foregroundLoading.value) return null;
    return publicQuery.data.value?.statistics ?? lastPublic.value?.statistics ?? null;
  });

  const loading = computed(() => {
    if (disposed.value) return false;
    if (foregroundLoading.value) return true;
    return (
      (listQuery.status.value === 'loading' && listQuery.isFetching.value)
      || (!admin
        && ((optionsQuery.status.value === 'loading' && optionsQuery.isFetching.value)
          || (publicQuery.status.value === 'loading' && publicQuery.isFetching.value)))
    );
  });

  const sending = computed(() => executeMutation.isPending.value);

  async function waitOrReloadQuery(
    keyChanged: boolean,
    keyGetter: () => readonly unknown[],
    queryHandle: { reload: () => Promise<void> },
  ) {
    if (keyChanged) {
      await nextTick();
      const live = queryClient.getQueryCache().find({ queryKey: keyGetter(), exact: true });
      if (live && live.state.fetchStatus === 'fetching') {
        await live.promise?.catch(() => undefined);
        return;
      }
    }
    await queryHandle.reload();
  }

  async function reload(after = cursor.value, candidatesAfter = optionCursor.value) {
    if (pending.value || sending.value || disposed.value) return;
    const prevListKey = listKey.value;
    const prevOptionsKey = optionsKey.value;
    const listChanged = after !== cursor.value;
    const optionsChanged = candidatesAfter !== optionCursor.value;

    void queryClient.cancelQueries({ queryKey: prevListKey, exact: true });
    if (!admin) {
      void queryClient.cancelQueries({ queryKey: prevOptionsKey, exact: true });
      void queryClient.cancelQueries({ queryKey: publicKey.value, exact: true });
    }

    foregroundLoading.value = true;
    listHasData = false;
    pollStep.value = 0;
    denied.value = false;
    error.value = null;
    publicError.value = null;
    cursor.value = after;
    optionCursor.value = candidatesAfter;

    try {
      await Promise.all([
        waitOrReloadQuery(listChanged, () => listKey.value, listQuery),
        admin ? Promise.resolve() : waitOrReloadQuery(optionsChanged, () => optionsKey.value, optionsQuery),
        admin ? Promise.resolve() : publicQuery.reload(),
      ]);
    } finally {
      if (!disposed.value) foregroundLoading.value = false;
    }
  }

  function prepare(operation: Operation) {
    if (!data.value || pending.value || loading.value || disposed.value) return;
    // Snapshot the body so editing a form cannot change an idempotent retry.
    pending.value = structuredClone(operation);
    completed.value = null;
    error.value = null;
  }

  function cancel() {
    if (!sending.value && !uncertain.value) pending.value = null;
  }

  async function submit() {
    if (!pending.value || sending.value || disposed.value) return;
    const operation = pending.value;
    error.value = null;
    errorDetail.value = null;
    let refresh = false;
    try {
      await executeMutation.mutateAsync(operation);
      if (disposed.value) return;
      pending.value = null;
      uncertain.value = false;
      refresh = true;
      completed.value = operation.kind === 'command' && operation.body.action === 'configure' && !operation.body.conditions ? 'labelSaved' : 'accepted';
    } catch (e) {
      if (disposed.value) return;
      const failure = e instanceof ContributionError ? e : new ContributionError('network', true);
      error.value = failure.code;
      errorDetail.value = failure.detailCode ?? null;
      uncertain.value = failure.uncertain;
      if (!failure.uncertain) pending.value = null;
      if (isDenied(failure)) {
        denied.value = true;
        listHasData = false;
        void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
        void queryClient.cancelQueries({ queryKey: optionsKey.value, exact: true });
        queryClient.setQueryData(listKey.value, UNDEFINED_DATA);
        queryClient.setQueryData(optionsKey.value, UNDEFINED_DATA);
      }
    }
    if (refresh) await reload('', '');
  }

  onScopeDispose(() => {
    disposed.value = true;
    writeController?.abort();
    pending.value = null;
    lastPublic.value = null;
    void queryClient.cancelQueries({ queryKey: listKey.value, exact: true });
    void queryClient.cancelQueries({ queryKey: optionsKey.value, exact: true });
    void queryClient.cancelQueries({ queryKey: publicKey.value, exact: true });
  });

  return {
    data: readonly(data),
    options: readonly(options),
    policy: readonly(policy),
    statistics: readonly(statistics),
    loading: readonly(loading),
    sending: readonly(sending),
    error: readonly(error),
    errorDetail: readonly(errorDetail),
    publicError: readonly(publicError),
    pending: readonly(pending),
    uncertain: readonly(uncertain),
    completed: readonly(completed),
    reload,
    prepare,
    cancel,
    submit,
    next: () => reload(data.value?.next_cursor),
    nextOptions: () => reload(cursor.value, options.value?.next_cursor),
    first: () => reload('', ''),
  };
}
