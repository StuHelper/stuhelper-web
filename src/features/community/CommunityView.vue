<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import {
  Bookmark,
  CalendarClock,
  ChevronRight,
  ClipboardList,
  GraduationCap,
  Heart,
  MapPin,
  MessageCircle,
  PenSquare,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-vue-next'
import { computed, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useScopedInfiniteQuery } from '../../shared/composables/async'
import { usePageFilters } from '../../shared/pageFilters'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import ChipScroller from '../../shared/ui/ChipScroller.vue'
import EmptyState from '../../shared/ui/EmptyState.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import SearchField from '../../shared/ui/SearchField.vue'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import { coursePath, teacherPath } from '../academic/paths'
import CommunityComposerDrawer from './CommunityComposerDrawer.vue'
import CommunityImage from './CommunityImage.vue'
import {
  mutualAidChannels,
  squareChannels,
  useCommunityApi,
  type BoyaCourse,
  type Channel,
  type LinkedTarget,
  type Post,
  type Zone,
} from './api'
import { formatCourseAttendance } from './attendance'

const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.communityPostsWrite))
const campusId = useCampusId()
const api = useCommunityApi()
const queryClient = useQueryClient()
const queryScope = useQueryScope()

const filters = usePageFilters(['zone', 'channel', 'q', 'boya_campus'] as const)
const zone = computed<Zone>(() => (filters.values.value.zone === 'mutual_aid' ? 'mutual_aid' : 'square'))
const channel = computed(() => {
  const raw = filters.values.value.channel
  if (zone.value === 'mutual_aid') {
    return (mutualAidChannels as readonly string[]).includes(raw) ? (raw as Channel) : 'boya'
  }
  return (squareChannels as readonly string[]).includes(raw) ? (raw as Channel) : ''
})
const boyaCampus = computed(() => filters.values.value.boya_campus.trim())
const searchQuery = computed(() => filters.values.value.q.trim())
const queryText = ref(filters.values.value.q)

const composerOpen = ref(false)
const composerZone = ref<Zone>('square')
const composerChannel = ref<Channel>('course')
const composerBoyaCourseId = ref('')
const reacting = shallowRef(new Set<string>())

const showBoyaDirectory = computed(() => zone.value === 'mutual_aid' && channel.value === 'boya')

const posts = useScopedInfiniteQuery<Post>(
  (scope) => queryKeys.community.posts(scope, {
    school: campusId.value,
    zone: 'square',
    channel: channel.value || undefined,
    q: searchQuery.value || undefined,
  }),
  async (cursor, signal) => api.listPosts(campusId.value, {
    zone: 'square',
    ...(channel.value ? { channel: channel.value } : {}),
    ...(searchQuery.value ? { q: searchQuery.value } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 20,
  }, signal),
  {
    enabled: () => Boolean(campusId.value) && zone.value === 'square',
    keepRows: true,
    staleTime: staleTimes.feed,
  },
)

const boyaCourses = useScopedInfiniteQuery<BoyaCourse>(
  (scope) => queryKeys.community.boyaCourses(scope, {
    school: campusId.value,
    campus: boyaCampus.value || undefined,
    q: searchQuery.value || undefined,
  }),
  async (cursor, signal) => api.listBoyaCourses(campusId.value, {
    ...(searchQuery.value ? { q: searchQuery.value } : {}),
    ...(boyaCampus.value ? { campus: boyaCampus.value } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 20,
  }, signal),
  {
    enabled: () => Boolean(campusId.value) && showBoyaDirectory.value,
    keepRows: true,
    staleTime: staleTimes.feed,
  },
)

const knownBoyaCampuses = ref<string[]>([])
watch(campusId, () => {
  knownBoyaCampuses.value = []
})
watch(
  () => boyaCourses.items.value,
  (items) => {
    const next = new Set(knownBoyaCampuses.value)
    let added = false
    for (const item of items) {
      if (item.campus_name && !next.has(item.campus_name)) {
        next.add(item.campus_name)
        added = true
      }
    }
    if (added) knownBoyaCampuses.value = [...next]
  },
  { immediate: true },
)
const boyaCampusOptions = computed(() => {
  const set = new Set(knownBoyaCampuses.value)
  if (boyaCampus.value) set.add(boyaCampus.value)
  return [...set]
})

watch(() => filters.values.value.q, (next) => {
  if (next !== queryText.value) queryText.value = next
})

let searchTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(searchTimer))
onDeactivated(() => {
  composerOpen.value = false
  clearTimeout(searchTimer)
})
watch(queryText, (value) => {
  clearTimeout(searchTimer)
  if (value.trim() === filters.values.value.q.trim()) return
  searchTimer = setTimeout(() => {
    filters.replace({ q: value.trim() || undefined })
  }, 260)
})

function setZone(next: Zone) {
  if (next === zone.value) return
  filters.replace({
    zone: next === 'square' ? undefined : next,
    channel: next === 'mutual_aid' ? 'boya' : undefined,
    boya_campus: undefined,
  })
}

function setChannel(next: string) {
  if (zone.value === 'mutual_aid') {
    filters.replace({ channel: next || 'boya' })
    return
  }
  filters.replace({ channel: next === channel.value ? undefined : next || undefined })
}

function setBoyaCampus(next: string) {
  filters.replace({ boya_campus: next === boyaCampus.value ? undefined : next || undefined })
}

function openComposer(targetZone: Zone = 'square', targetChannel: Channel = 'course', boyaId = '') {
  composerZone.value = targetZone
  composerChannel.value = targetChannel || 'course'
  composerBoyaCourseId.value = boyaId
  composerOpen.value = true
}

function onPostCreated(_receipt: unknown, createdZone: Zone, createdChannel: Channel) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.posts(queryScope.value) })
  clearTimeout(searchTimer)
  queryText.value = ''
  if (
    createdZone !== zone.value ||
    (channel.value && channel.value !== createdChannel) ||
    searchQuery.value
  ) {
    filters.replace({
      zone: createdZone === 'square' ? undefined : createdZone,
      channel: createdChannel,
      q: undefined,
    })
  } else {
    void posts.reload()
  }
  window.scrollTo?.({ top: 0, behavior: 'smooth' })
}

function seedPost(post: Post) {
  queryClient.setQueryData(queryKeys.community.post(queryScope.value, post.id), post)
}

function seedBoyaCourse(course: BoyaCourse) {
  queryClient.setQueryData(queryKeys.community.boyaCourse(queryScope.value, course.id), course)
}

function linkedTargetPath(target: LinkedTarget) {
  if (target.kind === 'course') return coursePath(target.id)
  if (target.kind === 'teacher') return teacherPath(target.id)
  if (target.kind === 'resource') return `/resources/items/${encodeURIComponent(target.id)}`
  return `/community/boya/${encodeURIComponent(target.id)}`
}

async function toggleReaction(post: Post, kind: 'like' | 'collect') {
  const lockKey = `${kind}:${post.id}`
  if (reacting.value.has(lockKey)) return
  const nextSet = new Set(reacting.value)
  nextSet.add(lockKey)
  reacting.value = nextSet
  const nextActive = kind === 'like' ? !post.liked : !post.collected
  try {
    const receipt = kind === 'like'
      ? await api.setLike(campusId.value, post.id, nextActive, crypto.randomUUID())
      : await api.setCollect(campusId.value, post.id, nextActive, crypto.randomUUID())
    posts.items.value = posts.items.value.map((row) => {
      if (row.id !== post.id) return row
      const updated = kind === 'like'
        ? { ...row, liked: receipt.active, like_count: receipt.count }
        : { ...row, collected: receipt.active, collect_count: receipt.count }
      seedPost(updated)
      return updated
    })
  } catch (error) {
    toast(errorText(errorCode(error)))
  } finally {
    const cleaned = new Set(reacting.value)
    cleaned.delete(lockKey)
    reacting.value = cleaned
  }
}

const formatDateTime = (iso?: string) => (iso ? format.value.dateTime(iso, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
</script>

<template>
  <div class="stack-lg">
    <PageHeader
      :title="t('nav.community')"
      :description="t('community.description')"
    >
      <template #actions>
        <button
          v-if="canWrite && zone === 'square'"
          type="button"
          class="btn btn-primary"
          @click="openComposer('square', channel || 'course')"
        >
          <PenSquare aria-hidden="true" />
          <span>{{ t('community.compose') }}</span>
        </button>
      </template>
    </PageHeader>

    <div class="community-toolbar">
      <div
        class="d-seg community-seg"
        role="group"
        :aria-label="t('community.composer.zone')"
      >
        <button
          type="button"
          class="btn community-seg-btn"
          :aria-pressed="zone === 'square'"
          @click="setZone('square')"
        >
          {{ t('community.zones.square') }}
        </button>
        <button
          type="button"
          class="btn community-seg-btn"
          :aria-pressed="zone === 'mutual_aid'"
          @click="setZone('mutual_aid')"
        >
          {{ t('community.zones.mutual_aid') }}
        </button>
      </div>
      <SearchField
        v-model="queryText"
        class="community-search"
        :aria-label="t('common.search')"
        :placeholder="zone === 'mutual_aid' ? t('community.searchAidPlaceholder') : t('community.searchPlaceholder')"
      />
    </div>

    <div class="community-filter-row">
      <ChipScroller
        :label="t('community.composer.channel')"
        class="community-chips-grow"
      >
        <button
          v-if="zone === 'square'"
          type="button"
          class="d-chip"
          :aria-pressed="channel === ''"
          @click="setChannel('')"
        >
          {{ t('common.all') }}
        </button>
        <button
          v-for="ch in (zone === 'square' ? squareChannels : mutualAidChannels)"
          :key="ch"
          type="button"
          class="d-chip"
          :aria-pressed="channel === ch"
          @click="setChannel(ch)"
        >
          {{ t(`community.channels.${ch}`) }}
        </button>
      </ChipScroller>
    </div>

    <section
      v-if="showBoyaDirectory"
      class="stack"
      aria-labelledby="community-boya-heading"
    >
      <div class="row-between">
        <div class="stack-xs">
          <h2
            id="community-boya-heading"
            class="d-title row"
          >
            <GraduationCap aria-hidden="true" />
            <span>{{ t('community.boya.directoryTitle') }}</span>
          </h2>
          <p class="subtle small">
            {{ t('community.boya.directoryHint') }}
          </p>
        </div>
        <div
          v-if="boyaCampusOptions.length || boyaCampus"
          class="community-chip-row"
        >
          <button
            type="button"
            class="d-chip"
            :aria-pressed="boyaCampus === ''"
            @click="setBoyaCampus('')"
          >
            {{ t('common.all') }}
          </button>
          <button
            v-for="name in boyaCampusOptions"
            :key="name"
            type="button"
            class="d-chip"
            :aria-pressed="boyaCampus === name"
            @click="setBoyaCampus(name)"
          >
            {{ name }}
          </button>
        </div>
      </div>

      <PagedState
        :status="boyaCourses.status.value"
        :error="boyaCourses.error.value"
        :count="boyaCourses.items.value.length"
        :next="boyaCourses.next.value"
        :appending="boyaCourses.appending.value"
        :filtered="Boolean(boyaCampus || searchQuery)"
        @retry="boyaCourses.reload()"
        @more="boyaCourses.loadMore()"
      >
        <template #empty>
          <EmptyState
            :icon="GraduationCap"
            :title="t('community.boya.emptyTitle')"
            :text="t('community.boya.emptyText')"
          />
        </template>
        <div class="community-boya-grid">
          <article
            v-for="course in boyaCourses.items.value"
            :key="course.id"
            class="card stack-sm community-boya-card"
          >
            <div class="stack-sm">
              <div class="row-between community-meta-row">
                <div class="community-badges">
                  <span class="community-tag community-tag-accent">{{ course.category_name || t('community.channels.boya') }}</span>
                  <span
                    v-if="course.campus_name"
                    class="community-tag"
                  >{{ course.campus_name }}</span>
                  <span
                    v-if="course.description_images?.length"
                    class="community-tag community-tag-media"
                  >{{ t('community.boya.hasImagesBadge') }}</span>
                  <span
                    v-if="course.has_homework"
                    class="community-tag community-tag-hw"
                  >{{ t('community.boya.homeworkBadge') }}</span>
                </div>
                <span
                  v-if="course.start_at"
                  class="subtle small row community-boya-time"
                ><CalendarClock
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ formatDateTime(course.start_at) }}</span>
              </div>

              <h3 class="community-card-title">
                <RouterLink
                  :to="`/community/boya/${encodeURIComponent(course.id)}`"
                  @click="seedBoyaCourse(course)"
                >
                  {{ course.course_name }}
                </RouterLink>
              </h3>

              <p
                v-if="course.description"
                class="community-boya-excerpt"
              >
                {{ course.description }}
              </p>

              <div
                class="community-boya-att-box"
                :class="`is-${formatCourseAttendance(course, t).mode}`"
              >
                <span class="subtle small">{{ t('community.boya.attendance.currentStatus') }}</span>
                <strong class="community-boya-att-val">{{ formatCourseAttendance(course, t).summary }}</strong>
              </div>

              <div class="community-boya-meta">
                <span v-if="course.teacher_name || course.college_name">
                  <UserCheck
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ [course.teacher_name, course.college_name].filter(Boolean).join(' · ') }}
                </span>
                <span v-if="course.location">
                  <MapPin
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ course.location }}
                </span>
                <span>
                  <Users
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ [course.audience_group, t('community.boya.maxCount', { count: format.number(course.max_count) })].filter(Boolean).join(' · ') }}
                </span>
                <span v-if="course.select_end_at">
                  <ClipboardList
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ t('community.boya.selectEnd', { time: formatDateTime(course.select_end_at) }) }}
                </span>
              </div>
            </div>

            <div class="community-boya-foot">
              <div class="community-boya-actions">
                <RouterLink
                  class="btn btn-sm btn-primary"
                  :to="`/community/boya/${encodeURIComponent(course.id)}/attendance`"
                  @click="seedBoyaCourse(course)"
                >
                  {{ t('community.boya.addAttendanceBtn') }}
                </RouterLink>
                <RouterLink
                  class="btn btn-sm"
                  :to="`/community/boya/${encodeURIComponent(course.id)}`"
                  @click="seedBoyaCourse(course)"
                >
                  {{ t('community.boya.viewDetailBtn') }}
                </RouterLink>
              </div>
            </div>
          </article>
        </div>
      </PagedState>
    </section>

    <section
      v-if="zone === 'square'"
      class="stack"
      aria-labelledby="community-feed-heading"
    >
      <h2
        id="community-feed-heading"
        class="d-title"
      >
        {{ t('community.zones.square') }}
      </h2>

      <PagedState
        :status="posts.status.value"
        :error="posts.error.value"
        :count="posts.items.value.length"
        :next="posts.next.value"
        :appending="posts.appending.value"
        :filtered="Boolean(channel || searchQuery)"
        @retry="posts.reload()"
        @more="posts.loadMore()"
      >
        <template #empty>
          <EmptyState
            :icon="Sparkles"
            :title="t('community.emptyTitle')"
            :text="t('community.emptyText')"
          />
        </template>
        <div class="community-feed">
          <article
            v-for="post in posts.items.value"
            :key="post.id"
            class="card stack-sm community-post-card"
          >
            <div class="row-between community-meta-row">
              <div class="community-badges">
                <span class="community-tag">{{ t(`community.channels.${post.channel}`) }}</span>
                <span
                  v-if="post.mutual_aid"
                  class="community-tag"
                  :class="`status-${post.mutual_aid.status}`"
                >
                  {{ t(`community.aid.statuses.${post.mutual_aid.status}`) }}
                </span>
                <span
                  v-if="post.state === 'pending_review'"
                  class="community-tag status-pending"
                >
                  {{ t('community.states.pending_review') }}
                </span>
              </div>
              <span class="subtle small">{{ format.ago(post.created_at) }}</span>
            </div>

            <template v-if="post.unavailable_reason === 'linked_target_unavailable'">
              <p class="muted small">
                {{ t('community.unavailablePlaceholder') }}
              </p>
            </template>
            <template v-else>
              <h3 class="community-card-title">
                <RouterLink
                  :to="`/community/posts/${encodeURIComponent(post.id)}`"
                  @click="seedPost(post)"
                >
                  {{ post.title }}
                </RouterLink>
              </h3>
              <p class="community-excerpt">
                {{ post.body }}
              </p>

              <div
                v-if="post.mutual_aid"
                class="community-aid-pills"
              >
                <span
                  v-if="post.mutual_aid.campus"
                  class="community-pill"
                >{{ post.mutual_aid.campus }}</span>
                <span
                  v-if="post.mutual_aid.location"
                  class="community-pill"
                ><MapPin
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ post.mutual_aid.location }}</span>
                <span
                  v-if="post.mutual_aid.event_time"
                  class="community-pill"
                ><CalendarClock
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ formatDateTime(post.mutual_aid.event_time) }}</span>
                <span
                  v-if="post.mutual_aid.reward_text"
                  class="community-pill community-pill-reward"
                >{{ post.mutual_aid.reward_text }}</span>
              </div>

              <div
                v-if="post.images?.length"
                class="community-images-row"
              >
                <CommunityImage
                  v-for="imgId in post.images.slice(0, 3)"
                  :key="imgId"
                  :ref-id="imgId"
                  :alt="post.title"
                  compact
                />
              </div>

              <div
                v-if="post.linked_target"
                class="community-link-row"
              >
                <RouterLink
                  class="community-link-pill"
                  :to="linkedTargetPath(post.linked_target)"
                >
                  <span>{{ t(`community.linkKinds.${post.linked_target.kind}`) }}</span>
                  <ChevronRight
                    class="inline-ico flip-rtl"
                    aria-hidden="true"
                  />
                </RouterLink>
              </div>

              <div
                v-if="post.tags?.length"
                class="community-tags-row"
              >
                <span
                  v-for="tag in post.tags"
                  :key="tag"
                  class="subtle small"
                >{{ `#${tag}` }}</span>
              </div>
            </template>

            <footer class="row-between community-card-foot">
              <div class="row small">
                <span class="community-author">{{ post.author?.anonymous ? t('community.anonymousStudent') : (post.author?.display_name || t('community.anonymousStudent')) }}</span>
                <span
                  v-if="post.author?.is_viewer"
                  class="community-own-badge"
                >{{ t('community.ownBadge') }}</span>
              </div>
              <div class="community-actions-row">
                <button
                  type="button"
                  class="btn btn-sm btn-ghost community-react-btn"
                  :aria-pressed="Boolean(post.liked)"
                  @click="toggleReaction(post, 'like')"
                >
                  <Heart
                    class="inline-ico"
                    :class="{ 'is-active': post.liked }"
                    aria-hidden="true"
                  />
                  <span>{{ format.number(post.like_count ?? 0) }}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-ghost community-react-btn"
                  :aria-pressed="Boolean(post.collected)"
                  @click="toggleReaction(post, 'collect')"
                >
                  <Bookmark
                    class="inline-ico"
                    :class="{ 'is-active': post.collected }"
                    aria-hidden="true"
                  />
                  <span>{{ format.number(post.collect_count ?? 0) }}</span>
                </button>
                <RouterLink
                  class="btn btn-sm btn-ghost community-react-btn"
                  :to="`/community/posts/${encodeURIComponent(post.id)}`"
                  @click="seedPost(post)"
                >
                  <MessageCircle
                    class="inline-ico"
                    aria-hidden="true"
                  />
                  <span>{{ format.number(post.comment_count ?? 0) }}</span>
                </RouterLink>
              </div>
            </footer>
          </article>
        </div>
      </PagedState>
    </section>

    <CommunityComposerDrawer
      :open="composerOpen"
      :initial-zone="composerZone"
      :initial-channel="composerChannel"
      :initial-boya-course-id="composerBoyaCourseId"
      :boya-courses="boyaCourses.items.value"
      @close="composerOpen = false"
      @created="onPostCreated"
    />
  </div>
</template>

<style scoped>
.community-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1.25rem; }
.community-seg { flex: none; }
.community-seg-btn { inline-size: auto; min-inline-size: max-content; padding-inline: 1rem; font-size: .875rem; font-weight: 550; }
.community-search { flex: 1 1 16rem; max-inline-size: 26rem; }
.community-filter-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
.community-chips-grow { flex: 1 1 auto; min-inline-size: 0; }
.community-chip-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-boya-grid { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); }
.community-boya-card { align-content: space-between; gap: .5rem; padding: .875rem 1rem; transition: transform .18s var(--ease), box-shadow .18s var(--ease); }
.community-boya-card:hover { transform: translateY(-1px); box-shadow: var(--shadow-lift); }
.community-boya-time { gap: .25rem; font-variant-numeric: tabular-nums; }
.community-boya-excerpt {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 1;
  line-clamp: 1;
  -webkit-box-orient: vertical;
  margin: 0;
  color: var(--label-2);
  font-size: .8125rem;
  line-height: 1.45;
}
.community-boya-att-box {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: .375rem .5rem;
  padding: .4375rem .625rem;
  border-radius: var(--radius-sm);
  background: var(--bg);
}
.community-boya-att-box.is-mutual_aid { background: var(--info-soft); }
.community-boya-att-val {
  font-size: .84375rem;
  font-weight: 650;
  color: var(--label);
  overflow-wrap: anywhere;
}
.community-boya-att-box.is-mutual_aid .community-boya-att-val { color: var(--info); }
.community-boya-meta { display: grid; gap: .3125rem; color: var(--label-2); font-size: .8125rem; }
.community-boya-meta span { display: inline-flex; align-items: center; gap: .3125rem; overflow-wrap: anywhere; }
.community-boya-foot { display: flex; align-items: center; justify-content: flex-end; gap: .5rem; flex-wrap: wrap; padding-block-start: .625rem; border-block-start: .5px solid var(--separator); }
.community-boya-actions { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-tag-media { background: var(--success-soft); color: var(--success); }
.community-tag-hw { background: var(--warning-soft); color: var(--warning); }
.community-feed { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); }
.community-post-card { align-content: start; }
.community-meta-row { gap: .5rem; flex-wrap: wrap; }
.community-badges { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-tag { display: inline-flex; align-items: center; padding: .125rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; }
.community-tag-accent { background: var(--accent-soft); color: var(--accent); }
.community-tag.status-open { background: var(--success-soft); color: var(--success); }
.community-tag.status-in_progress { background: var(--info-soft); color: var(--info); }
.community-tag.status-completed { background: var(--fill); color: var(--label-2); }
.community-tag.status-closed { background: var(--danger-soft); color: var(--danger); }
.community-tag.status-pending { background: var(--warning-soft); color: var(--warning); }
.community-card-title { font-size: 1.0625rem; font-weight: 620; line-height: 1.35; overflow-wrap: anywhere; }
.community-card-title a { color: inherit; }
.community-card-title a:hover { color: var(--accent); text-decoration: none; }
.community-excerpt { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; color: var(--label-2); font-size: .9375rem; line-height: 1.5; white-space: pre-line; }
.community-aid-pills { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-pill { display: inline-flex; align-items: center; gap: .25rem; padding: .1875rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .8125rem; }
.community-pill-reward { background: var(--warning-soft); color: var(--warning); font-weight: 550; }
.community-images-row { display: flex; flex-wrap: wrap; gap: .5rem; }
.community-link-row { display: flex; }
.community-link-pill { display: inline-flex; align-items: center; gap: .25rem; padding: .25rem .75rem; border-radius: var(--pill); background: var(--accent-soft); color: var(--accent); font-size: .8125rem; font-weight: 550; }
.community-link-pill:hover { text-decoration: none; filter: brightness(.95); }
.community-tags-row { display: flex; flex-wrap: wrap; gap: .5rem; }
.community-card-foot { padding-block-start: .5rem; border-block-start: .5px solid var(--separator); gap: .5rem; flex-wrap: wrap; }
.community-author { color: var(--label-2); font-weight: 550; }
.community-own-badge { padding: .0625rem .5rem; border-radius: var(--pill); background: var(--accent-soft); color: var(--accent); font-size: .75rem; font-weight: 600; }
.community-actions-row { display: inline-flex; align-items: center; gap: .25rem; }
.community-react-btn { gap: .25rem; }
.community-react-btn[aria-pressed="true"] { color: var(--accent); }
.inline-ico { inline-size: .875rem; block-size: .875rem; vertical-align: middle; }
.is-active { fill: currentColor; }
</style>
