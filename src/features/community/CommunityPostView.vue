<script setup lang="ts">
import { useCommunityAction } from './communityAction'
import { communityByline } from './byline'
import AuthorLabel from '../../shared/ui/AuthorLabel.vue'
import { useQueryClient } from '@tanstack/vue-query'
import { Bookmark, CalendarClock, ChevronRight, Flag, Heart, MapPin, Trash2 } from 'lucide-vue-next'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useMutation, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import AppSelect from '../../shared/ui/AppSelect.vue'
import EmptyState from '../../shared/ui/EmptyState.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { askConfirm } from '../../shared/ui/confirm'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import { coursePath, teacherPath } from '../academic/paths'
import CommunityImage from './CommunityImage.vue'
import {
  mutualAidStatuses,
  useCommunityApi,
  type Comment,
  type LinkedTarget,
  type MutualAidStatus,
  type Post,
} from './api'

const props = defineProps<{ id: string }>()

const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const router = useRouter()
const campusId = useCampusId()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.communityPostsWrite))
const api = useCommunityApi()
const queryClient = useQueryClient()
const queryScope = useQueryScope()

const post = useScopedQuery(
  (scope) => queryKeys.community.post(scope, props.id),
  (signal) => api.getPost(campusId.value, props.id, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepData: true,
    staleTime: staleTimes.feed,
    refetchOnMount: 'always',
  },
)

const comments = useScopedInfiniteQuery<Comment>(
  (scope) => queryKeys.community.comments(scope, props.id, { school: campusId.value }),
  (cursor, signal) => api.listComments(campusId.value, props.id, { ...(cursor ? { cursor } : {}), limit: 30 }, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepRows: true,
    staleTime: staleTimes.feed,
  },
)

const statusMutation = useMutation()
const postTarget = () => ({ kind: 'post' as const, id: props.id })
const commentMutation = useCommunityAction('comment', postTarget)
const reactions = {
  like: useCommunityAction('like', postTarget),
  collect: useCommunityAction('collect', postTarget),
}

const commentBody = ref('')
const commentAnon = ref(false)
const reportTarget = ref<{ kind: 'post' | 'comment'; id: string }>()
const reportForm = reactive({ category: 'other', reason: '' })
const reportMutation = useCommunityAction('report', () => reportTarget.value)
watch([() => props.id, () => queryScope.value.principalId, campusId], () => {
  reportTarget.value = undefined
  commentBody.value = ''
  commentAnon.value = false
})
const deletingPost = ref(false)
const deletingComments = shallowRef(new Set<string>())

function linkedTargetPath(target: LinkedTarget) {
  if (target.kind === 'course') return coursePath(target.id)
  if (target.kind === 'teacher') return teacherPath(target.id)
  if (target.kind === 'resource') return `/resources/items/${encodeURIComponent(target.id)}`
  return `/community/boya/${encodeURIComponent(target.id)}`
}

async function toggleReaction(kind: 'like' | 'collect') {
  const row = post.data.value
  const mutation = reactions[kind]
  const school = campusId.value
  if (!row || row.id !== props.id || row.school_id !== school || mutation.busy.value) return
  const id = row.id
  const scope = queryScope.value
  const nextActive = kind === 'like' ? !row.liked : !row.collected
  const receipt = await mutation.run(nextActive, (active, key) => kind === 'like'
    ? api.setLike(school, id, active, key)
    : api.setCollect(school, id, active, key))
  if (id !== props.id || school !== campusId.value || scope.principalId !== queryScope.value.principalId || scope.schoolId !== queryScope.value.schoolId) return
  if (!receipt) {
    if (mutation.error.value) toast(errorText(mutation.error.value))
    return
  }
  queryClient.setQueryData<Post>(queryKeys.community.post(scope, id), current => {
    if (current?.id !== id || current.school_id !== school) return
    return kind === 'like'
      ? { ...current, liked: receipt.active, like_count: receipt.count }
      : { ...current, collected: receipt.active, collect_count: receipt.count }
  })
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(scope) })
}

async function handleAidStatusUpdated(receipt: unknown) {
  if (!receipt) return
  toast(t('community.detail.statusUpdated'))
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(queryScope.value) })
  await post.reload()
}

async function updateAidStatus(nextStatus: string) {
  const row = post.data.value
  if (!row || !row.mutual_aid || statusMutation.busy.value || statusMutation.uncertain.value || !mutualAidStatuses.includes(nextStatus as MutualAidStatus)) return
  if (nextStatus === row.mutual_aid.status) return
  const receipt = await statusMutation.run('community-aid-status', nextStatus, (status, key) =>
    api.updatePost(campusId.value, row.id, { revision: row.revision, mutual_aid: { ...row.mutual_aid!, status: status as MutualAidStatus } }, key),
  )
  await handleAidStatusUpdated(receipt)
}

async function retryAidStatus() {
  await handleAidStatusUpdated(await statusMutation.retry())
}

async function deleteCurrentPost() {
  const row = post.data.value
  if (!row || deletingPost.value) return
  if (!await askConfirm(t('community.detail.deleteConfirm'))) return
  deletingPost.value = true
  try {
    await api.deletePost(campusId.value, row.id, row.revision, crypto.randomUUID())
    toast(t('community.detail.deleted'))
    queryClient.removeQueries({ queryKey: queryKeys.community.post(queryScope.value, row.id) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(queryScope.value) })
    void router.push('/community')
  } catch (error) {
    toast(errorText(errorCode(error)))
  } finally {
    deletingPost.value = false
  }
}

async function handleCommentCreated(receipt: { state?: string } | undefined) {
  if (!receipt) return
  commentBody.value = ''
  commentAnon.value = false
  toast(t(receipt.state === 'pending_review' ? 'community.composer.submittedReview' : 'community.detail.commentPosted'))
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(queryScope.value) })
  await Promise.all([comments.reload(), post.reload()])
}

async function submitComment() {
  const text = commentBody.value.trim()
  if (!text || commentMutation.busy.value || commentMutation.uncertain.value) return
  const school = campusId.value
  const id = props.id
  const receipt = await commentMutation.run({ body: text, anonymous: commentAnon.value }, (data, key) =>
    api.createComment(school, id, data, key),
  )
  await handleCommentCreated(receipt)
}

async function retryComment() {
  const receipt = await commentMutation.retry() as { state?: string } | undefined
  await handleCommentCreated(receipt)
}

async function removeComment(comment: Comment) {
  if (deletingComments.value.has(comment.id)) return
  if (!await askConfirm(t('community.detail.deleteCommentConfirm'))) return
  const nextSet = new Set(deletingComments.value)
  nextSet.add(comment.id)
  deletingComments.value = nextSet
  try {
    await api.deleteComment(campusId.value, comment.id, comment.revision, crypto.randomUUID())
    toast(t('community.detail.commentDeleted'))
    void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(queryScope.value) })
    await Promise.all([comments.reload(), post.reload()])
  } catch (error) {
    toast(errorText(errorCode(error)))
  } finally {
    const cleaned = new Set(deletingComments.value)
    cleaned.delete(comment.id)
    deletingComments.value = cleaned
  }
}

function openReport(kind: 'post' | 'comment', id: string) {
  reportForm.category = 'other'
  reportForm.reason = ''
  reportTarget.value = { kind, id }
  reportMutation.dismiss()
}

function handleReportSubmitted(receipt: unknown) {
  if (!receipt) return
  reportTarget.value = undefined
  toast(t('community.detail.reportSubmitted'))
}

async function submitReport() {
  const target = reportTarget.value
  if (!target || !reportForm.reason.trim() || reportMutation.busy.value || reportMutation.uncertain.value) return
  const school = campusId.value
  const receipt = await reportMutation.run({ target, ...reportForm, reason: reportForm.reason.trim() }, ({ target: snapTarget, ...data }, key) =>
    snapTarget.kind === 'post'
      ? api.reportPost(school, snapTarget.id, data, key)
      : api.reportComment(school, snapTarget.id, data, key),
  )
  handleReportSubmitted(receipt)
}

async function retryReport() {
  handleReportSubmitted(await reportMutation.retry())
}

const formatDateTime = (iso?: string) => (iso ? format.value.dateTime(iso, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
</script>

<template>
  <div class="stack-lg">
    <PageHeader
      :title="post.data.value?.title || t('nav.community')"
      back="/community"
      :back-label="t('nav.community')"
    >
      <template
        v-if="post.data.value"
        #actions
      >
        <button
          type="button"
          class="btn btn-sm"
          @click="openReport('post', post.data.value.id)"
        >
          <Flag aria-hidden="true" />
          <span>{{ t('community.detail.report') }}</span>
        </button>
        <button
          v-if="post.data.value.author?.is_viewer"
          type="button"
          class="btn btn-sm btn-danger"
          :disabled="deletingPost"
          @click="deleteCurrentPost"
        >
          <Trash2 aria-hidden="true" />
          <span>{{ t('common.remove') }}</span>
        </button>
      </template>
    </PageHeader>

    <ErrorNotice
      v-if="post.status.value === 'error'"
      :code="post.error.value"
      @retry="post.reload()"
    />

    <template v-else-if="post.data.value">
      <article class="card stack">
        <div class="row-between community-meta-row">
          <div class="row small">
            <span class="community-tag">{{ t(`community.channels.${post.data.value.channel}`) }}</span>
            <span class="community-author"><AuthorLabel
              v-bind="communityByline(post.data.value.author, t('community.anonymousStudent'))"
            /></span>
            <span class="subtle">{{ format.dateTime(post.data.value.created_at) }}</span>
          </div>
          <span
            v-if="post.data.value.state !== 'published'"
            class="community-tag status-pending"
          >{{ t(`community.states.${post.data.value.state}`) }}</span>
        </div>

        <p
          v-if="post.data.value.unavailable_reason === 'linked_target_unavailable'"
          class="notice notice-warning"
        >
          {{ t('community.unavailablePlaceholder') }}
        </p>

        <template v-else>
          <div
            v-if="post.data.value.mutual_aid"
            class="card stack-sm community-aid-panel"
          >
            <div class="row-between community-meta-row">
              <strong class="small">{{ t('community.composer.aidDetails') }}</strong>
              <AppSelect
                v-if="post.data.value.author?.is_viewer"
                :model-value="post.data.value.mutual_aid.status"
                class="community-status-select"
                :aria-label="t('community.aid.statusLabel')"
                :disabled="statusMutation.busy.value || statusMutation.uncertain.value"
                @update:model-value="updateAidStatus"
              >
                <option
                  v-for="st in mutualAidStatuses"
                  :key="st"
                  :value="st"
                >
                  {{ t(`community.aid.statuses.${st}`) }}
                </option>
              </AppSelect>
              <span
                v-else
                class="community-tag"
                :class="`status-${post.data.value.mutual_aid.status}`"
              >{{ t(`community.aid.statuses.${post.data.value.mutual_aid.status}`) }}</span>
            </div>
            <div class="community-aid-grid">
              <div v-if="post.data.value.mutual_aid.campus">
                <span class="subtle small">{{ t('community.aid.campus') }}</span>
                <p>{{ post.data.value.mutual_aid.campus }}</p>
              </div>
              <div v-if="post.data.value.mutual_aid.location">
                <span class="subtle small">{{ t('community.aid.location') }}</span>
                <p>
                  <MapPin
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ post.data.value.mutual_aid.location }}
                </p>
              </div>
              <div v-if="post.data.value.mutual_aid.event_time">
                <span class="subtle small">{{ t('community.aid.eventTime') }}</span>
                <p>
                  <CalendarClock
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ formatDateTime(post.data.value.mutual_aid.event_time) }}
                </p>
              </div>
              <div v-if="post.data.value.mutual_aid.deadline_at">
                <span class="subtle small">{{ t('community.aid.deadline') }}</span>
                <p>{{ formatDateTime(post.data.value.mutual_aid.deadline_at) }}</p>
              </div>
              <div v-if="post.data.value.mutual_aid.reward_text">
                <span class="subtle small">{{ t('community.aid.reward') }}</span>
                <p>{{ post.data.value.mutual_aid.reward_text }}</p>
              </div>
              <div v-if="post.data.value.mutual_aid.contact_hint">
                <span class="subtle small">{{ t('community.aid.contactHint') }}</span>
                <p>{{ post.data.value.mutual_aid.contact_hint }}</p>
              </div>
            </div>
            <MutationNotice
              :busy="statusMutation.busy.value"
              :error="statusMutation.error.value"
              :uncertain="statusMutation.uncertain.value"
              @retry="retryAidStatus"
            />
          </div>

          <div class="community-body">
            {{ post.data.value.body }}
          </div>

          <div
            v-if="post.data.value.images?.length"
            class="community-gallery"
          >
            <CommunityImage
              v-for="imgId in post.data.value.images"
              :key="imgId"
              :ref-id="imgId"
              :alt="post.data.value.title"
            />
          </div>

          <div
            v-if="post.data.value.linked_target"
            class="community-link-box"
          >
            <RouterLink
              class="btn btn-sm"
              :to="linkedTargetPath(post.data.value.linked_target)"
            >
              <span>{{ t(`community.linkKinds.${post.data.value.linked_target.kind}`) }}</span>
              <ChevronRight
                class="inline-ico flip-rtl"
                aria-hidden="true"
              />
            </RouterLink>
          </div>

          <div
            v-if="post.data.value.tags?.length"
            class="community-tags-row"
          >
            <span
              v-for="tag in post.data.value.tags"
              :key="tag"
              class="community-tag"
            >{{ `#${tag}` }}</span>
          </div>
        </template>

        <footer class="row community-detail-actions">
          <button
            type="button"
            class="btn btn-sm"
            :aria-pressed="Boolean(post.data.value.liked)"
            :disabled="reactions.like.busy.value"
            @click="toggleReaction('like')"
          >
            <Heart
              class="inline-ico"
              :class="{ 'is-active': post.data.value.liked }"
              aria-hidden="true"
            />
            <span>{{ format.number(post.data.value.like_count ?? 0) }}</span>
          </button>
          <button
            type="button"
            class="btn btn-sm"
            :aria-pressed="Boolean(post.data.value.collected)"
            :disabled="reactions.collect.busy.value"
            @click="toggleReaction('collect')"
          >
            <Bookmark
              class="inline-ico"
              :class="{ 'is-active': post.data.value.collected }"
              aria-hidden="true"
            />
            <span>{{ format.number(post.data.value.collect_count ?? 0) }}</span>
          </button>
        </footer>
      </article>

      <section
        class="stack"
        aria-labelledby="community-comments-heading"
      >
        <h2
          id="community-comments-heading"
          class="d-title"
        >
          {{ t('community.detail.comments', { count: format.number(post.data.value.comment_count ?? comments.items.value.length) }) }}
        </h2>

        <form
          v-if="canWrite"
          class="card stack-sm"
          @submit.prevent="submitComment"
        >
          <label class="field">
            <span>{{ t('community.detail.commentInput') }}</span>
            <textarea
              v-model="commentBody"
              class="input community-comment-box"
              rows="3"
              maxlength="1000"
              :placeholder="t('community.detail.commentPlaceholder')"
              required
            />
          </label>
          <div class="row-between community-meta-row">
            <label class="community-check">
              <input
                v-model="commentAnon"
                type="checkbox"
              >
              <span>{{ t('community.composer.anonymous') }}</span>
            </label>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="commentMutation.busy.value || commentMutation.uncertain.value"
            >
              {{ t('common.submit') }}
            </button>
          </div>
          <MutationNotice
            :busy="commentMutation.busy.value"
            :error="commentMutation.error.value"
            :uncertain="commentMutation.uncertain.value"
            @retry="retryComment"
          />
        </form>

        <PagedState
          :status="comments.status.value"
          :error="comments.error.value"
          :count="comments.items.value.length"
          :next="comments.next.value"
          :appending="comments.appending.value"
          @retry="comments.reload()"
          @more="comments.loadMore()"
        >
          <template #empty>
            <EmptyState
              :text="t('community.detail.noCommentsTitle')"
              :hint="t('community.detail.noCommentsText')"
            />
          </template>
          <ul class="group">
            <li
              v-for="item in comments.items.value"
              :key="item.id"
              class="group-row community-comment-row"
            >
              <div class="group-body">
                <div class="row-between community-meta-row">
                  <span class="small community-author">
                    <AuthorLabel
                      v-bind="communityByline(item.author, t('community.anonymousStudent'))"
                    />
                    <span
                      v-if="item.is_post_author"
                      class="community-tag community-op-badge"
                    >{{ t('community.detail.opBadge') }}</span>
                    <span class="subtle"> · {{ format.ago(item.created_at) }}</span>
                  </span>
                  <div class="row">
                    <button
                      type="button"
                      class="btn btn-sm btn-ghost"
                      :aria-label="t('community.detail.report')"
                      @click="openReport('comment', item.id)"
                    >
                      <Flag
                        class="inline-ico"
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      v-if="item.author.is_viewer"
                      type="button"
                      class="btn btn-sm btn-ghost"
                      :aria-label="t('common.remove')"
                      :disabled="deletingComments.has(item.id)"
                      @click="removeComment(item)"
                    >
                      <Trash2
                        class="inline-ico"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
                <p class="community-comment-text">
                  {{ item.body }}
                </p>
              </div>
            </li>
          </ul>
        </PagedState>
      </section>
    </template>

    <SheetDialog
      :open="Boolean(reportTarget)"
      :title="t('community.detail.reportTitle')"
      @close="reportTarget = undefined"
    >
      <form
        id="community-report-form"
        class="stack"
        @submit.prevent="submitReport"
      >
        <label class="field">
          <span>{{ t('community.detail.reportReason') }}</span>
          <textarea
            v-model="reportForm.reason"
            class="input"
            rows="4"
            maxlength="500"
            :placeholder="t('community.detail.reportPlaceholder')"
            required
          />
        </label>
        <MutationNotice
          :busy="reportMutation.busy.value"
          :error="reportMutation.error.value"
          :uncertain="reportMutation.uncertain.value"
          @retry="retryReport"
        />
        <div class="sheet-actions">
          <button
            type="button"
            class="btn"
            @click="reportTarget = undefined"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="reportMutation.busy.value || reportMutation.uncertain.value"
          >
            {{ t('common.submit') }}
          </button>
        </div>
      </form>
    </SheetDialog>
  </div>
</template>

<style scoped>
.community-meta-row { gap: .5rem; flex-wrap: wrap; }
.community-tag { display: inline-flex; align-items: center; padding: .125rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; }
.community-tag.status-open { background: var(--success-soft); color: var(--success); }
.community-tag.status-in_progress { background: var(--info-soft); color: var(--info); }
.community-tag.status-completed { background: var(--fill); color: var(--label-2); }
.community-tag.status-closed { background: var(--danger-soft); color: var(--danger); }
.community-tag.status-pending { background: var(--warning-soft); color: var(--warning); }
.community-author { color: var(--label-2); font-weight: 550; }
.community-op-badge { margin-inline-start: .375rem; background: var(--accent-soft, var(--info-soft)); color: var(--accent); }
.community-aid-panel { padding: .875rem; background: var(--fill); box-shadow: none; }
.community-aid-grid { display: grid; gap: .625rem 1rem; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); }
.community-status-select { min-inline-size: 8.5rem; }
.community-body { font-size: 1rem; line-height: 1.65; white-space: pre-line; overflow-wrap: anywhere; }
.community-gallery { display: grid; gap: .625rem; grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr)); }
.community-link-box { display: flex; }
.community-tags-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-detail-actions { gap: .5rem; padding-block-start: .5rem; border-block-start: .5px solid var(--separator); }
.community-detail-actions .btn[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
.community-comment-box { min-block-size: 5rem; resize: vertical; }
.community-check { display: inline-flex; align-items: center; gap: .5rem; font-size: .875rem; cursor: pointer; }
.community-comment-row { align-items: stretch; }
.community-comment-text { white-space: pre-line; overflow-wrap: anywhere; }
.inline-ico { inline-size: .875rem; block-size: .875rem; vertical-align: middle; }
.is-active { fill: currentColor; }
</style>
