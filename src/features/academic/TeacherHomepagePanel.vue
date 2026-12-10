<script setup lang="ts">
import { Flag, Globe2, PenLine } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { errorCode } from '../../shared/api/errors'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import { useSession } from '../../shared/session'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { useVerification, verificationPages } from '../verification/api'
import HomepageMedia from './HomepageMedia.vue'
import HomepageText from './HomepageText.vue'
import TeacherComplaintForm from './TeacherComplaintForm.vue'
import { contactMarker, supervisorKey, textFields, useTeacherHomepage, type HomepageMedium, type HomepageProfile, type HomepageView } from './teacherHomepage'

// The teacher's official homepage as the school allows it to be shown: facts, contact,
// biography, research and the homepage's own sections. Everything is plain text. The
// teacher (by an active teacher credential for this catalog entry) may ask for changes;
// any other signed-in reader may complain about the content.
const props = defineProps<{ teacherId: string }>()
const { t } = useI18n()
const api = useTeacherHomepage()
const verification = useVerification()
const session = useSession()

// Contacts stay hidden in the shared default query cache. Revealing them reads the page
// separately into component-local state and clears it on unmount or teacher switch.
const revealContacts = ref(false)
const homepage = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'teacher-homepage', 'view', props.teacherId],
  (signal) => api.homepage(props.teacherId, signal, false),
  { keepData: true, staleTime: staleTimes.detail },
)
const revealed = shallowRef<HomepageView>()
const revealing = ref(false)
const revealError = ref('')
let revealRequest: AbortController | undefined
function forgetReveal() {
  revealRequest?.abort()
  revealRequest = undefined
  revealing.value = false
  revealError.value = ''
  revealed.value = undefined
}
async function showContacts() {
  if (revealing.value) return
  const controller = new AbortController()
  revealRequest = controller
  revealing.value = true
  revealError.value = ''
  try {
    const view = await api.homepage(props.teacherId, controller.signal, true)
    if (revealRequest !== controller) return
    revealed.value = view
    revealContacts.value = true
  } catch (failure) {
    if (revealRequest !== controller) return
    revealError.value = errorCode(failure)
  } finally {
    if (revealRequest === controller) revealing.value = false
  }
}
onBeforeUnmount(() => {
  forgetReveal()
  revealContacts.value = false
})
// Wait for the reader's own credentials before offering either action.
const owner = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'teacher-homepage', 'owner', props.teacherId, session.state.value],
  async (signal) => {
    if (session.state.value !== 'member') return false
    const credentials = await verificationPages((after) => verification.list('TeacherCredential', '/api/v1/verification/teacher-credentials', { limit: 100, after, signal }))
    return credentials.items.some((item) => item.state === 'active' && item.teacher_ids.includes(props.teacherId))
  },
  { staleTime: staleTimes.detail },
)
// Body media load on their own: a failure leaves the text of the page in place.
const media = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'teacher-homepage', 'media', props.teacherId],
  (signal) => api.media(props.teacherId, signal),
  { staleTime: staleTimes.detail },
)
let refreshedAfterImageDenial = false
watch(() => props.teacherId, () => {
  refreshedAfterImageDenial = false
  forgetReveal()
  revealContacts.value = false
})
// An image can disappear because its entire source section was withdrawn.
function mediaGone() {
  if (refreshedAfterImageDenial) return
  refreshedAfterImageDenial = true
  const wasRevealed = revealContacts.value
  forgetReveal()
  revealContacts.value = false
  void homepage.reload()
  void media.reload()
  // Re-reveal contacts only into local component state so the default cache stays hidden.
  if (wasRevealed) void showContacts()
}
const view = computed(() => revealed.value ?? homepage.data.value)
const profile = computed<HomepageProfile | undefined>(() => view.value?.profile)
const mediaOf = (field: 'biography' | 'research') => (media.data.value ?? []).filter((item) => item.field === field)
const sections = computed(() => {
  const groups = new Map<string, HomepageMedium[]>()
  for (const item of media.data.value ?? []) {
    if (item.field !== 'sections') continue
    const title = item.section ?? ''
    const group = groups.get(title)
    if (group) group.push(item)
    else groups.set(title, [item])
  }
  // The contract identifies a section by title. Keep repeated text sections,
  // attach the group once, then append media-only sections in source order.
  const rows = (profile.value?.sections ?? []).map(({ title, text }) => {
    const items = groups.get(title) ?? []
    groups.delete(title)
    return { title, text, media: items }
  })
  for (const [title, items] of groups) rows.push({ title, text: '', media: items })
  return rows
})

// Short facts in a definition list; long texts and sections follow as paragraphs.
const shortFacts = ['position', 'education', 'degree', 'discipline', 'email', 'phone', 'office_location', 'hire_date'] as const
const facts = computed(() => {
  const value = profile.value
  if (!value) return []
  return shortFacts.filter((key) => value[key]).map((key) => ({ key, text: value[key] as string }))
})
const hasContent = computed(() => {
  if (homepage.status.value !== 'ready') return false
  if (media.data.value?.length || view.value?.contacts_available) return true
  const value = profile.value
  return !!value && (textFields.some((key) => value[key]) || value.supervisors.length > 0 || value.fields.length > 0 || value.sections.length > 0 || !!value.photo)
})
const mediaFailed = computed(() => homepage.status.value === 'ready' && media.status.value === 'error')

// The photo is read with the session and shown from a temporary object URL.
const photoUrl = ref('')
let photoRequest: AbortController | undefined
function releasePhoto() {
  photoRequest?.abort()
  photoRequest = undefined
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  photoUrl.value = ''
}
watch(() => profile.value?.photo?.url, async (url) => {
  releasePhoto()
  if (!url) return
  const controller = new AbortController()
  photoRequest = controller
  try {
    const blob = await api.photo(url, controller.signal)
    if (!controller.signal.aborted) photoUrl.value = URL.createObjectURL(blob)
  } catch {
    // A photo that cannot be read (withdrawn, expired) is simply left out.
  }
})
onBeforeUnmount(releasePhoto)

const complaining = ref(false)
</script>

<template>
  <section
    v-if="homepage.status.value === 'error' || hasContent || mediaFailed || owner.data.value"
    class="section"
    aria-labelledby="teacher-homepage-title"
  >
    <div class="row-between">
      <h2
        id="teacher-homepage-title"
        class="d-title"
      >
        <Globe2 aria-hidden="true" />{{ t('teacherHomepage.title') }}
      </h2>
      <div class="row">
        <RouterLink
          v-if="owner.data.value"
          class="btn btn-sm"
          :to="`/me/teacher-homepage/${encodeURIComponent(teacherId)}`"
        >
          <PenLine aria-hidden="true" />{{ t('teacherHomepage.manage') }}
        </RouterLink>
        <button
          v-else-if="hasContent && owner.data.value === false && session.state.value === 'member'"
          class="btn btn-sm btn-ghost"
          type="button"
          @click="complaining = true"
        >
          <Flag aria-hidden="true" />{{ t('teacherHomepage.complain') }}
        </button>
        <ErrorNotice
          v-else-if="hasContent && owner.status.value === 'error'"
          :code="owner.error.value"
          @retry="owner.reload()"
        />
      </div>
    </div>
    <ErrorNotice
      v-if="homepage.status.value === 'error'"
      :code="homepage.error.value"
      @retry="homepage.reload()"
    />
    <p
      v-else-if="!hasContent && !mediaFailed"
      class="muted small"
    >
      {{ t('teacherHomepage.empty') }}
    </p>
    <article
      v-else-if="hasContent"
      class="card stack homepage"
    >
      <div
        v-if="profile"
        class="homepage-head"
      >
        <img
          v-if="photoUrl && profile.photo"
          class="homepage-photo"
          :src="photoUrl"
          :width="profile.photo.width"
          :height="profile.photo.height"
          :alt="t('teacherHomepage.photo', { name: profile.name?.replaceAll(contactMarker, '') ?? '' })"
        >
        <div class="stack-sm">
          <p
            v-if="profile.name"
            class="homepage-name"
          >
            <HomepageText
              :text="profile.name"
              :revealing="revealing"
              plain
              @reveal="showContacts"
            />
          </p>
          <p
            v-if="profile.supervisors.length"
            class="row"
          >
            <span
              v-for="item in profile.supervisors"
              :key="item"
              class="tag"
            >{{ t(`teacherHomepage.supervisors.${supervisorKey(item)}`) }}</span>
          </p>
          <dl
            v-if="facts.length"
            class="facts"
          >
            <div
              v-for="fact in facts"
              :key="fact.key"
            >
              <dt>{{ t(`teacherHomepage.fields.${fact.key}`) }}</dt>
              <dd class="prewrap">
                <HomepageText
                  :text="fact.text"
                  :revealing="revealing"
                  @reveal="showContacts"
                />
              </dd>
            </div>
          </dl>
        </div>
      </div>
      <div
        v-for="part in (['biography', 'research'] as const)"
        v-show="profile?.[part] || mediaOf(part).length"
        :key="part"
        class="stack-sm"
      >
        <h3>{{ t(`teacherHomepage.fields.${part}`) }}</h3>
        <p
          v-if="profile?.[part]"
          class="prewrap"
        >
          <HomepageText
            :text="profile[part]"
            :revealing="revealing"
            @reveal="showContacts"
          />
        </p>
        <HomepageMedia
          :items="mediaOf(part)"
          @gone="mediaGone"
        />
      </div>
      <dl
        v-if="profile?.fields.length"
        class="facts"
      >
        <div
          v-for="(item, index) in profile.fields"
          :key="index"
        >
          <dt>
            <HomepageText
              :text="item.label"
              :revealing="revealing"
              plain
              @reveal="showContacts"
            />
          </dt>
          <dd class="prewrap">
            <HomepageText
              :text="item.value || t('common.notProvided')"
              :revealing="revealing"
              @reveal="showContacts"
            />
          </dd>
        </div>
      </dl>
      <details
        v-for="(item, index) in sections"
        :key="index"
        class="homepage-section"
      >
        <summary>
          <HomepageText
            :text="item.title || t('teacherHomepage.media.untitled')"
            :revealing="revealing"
            plain
            @reveal="showContacts"
          />
        </summary>
        <p
          v-if="item.text"
          class="prewrap"
        >
          <HomepageText
            :text="item.text"
            :revealing="revealing"
            @reveal="showContacts"
          />
        </p>
        <HomepageMedia
          :items="item.media"
          @gone="mediaGone"
        />
      </details>
      <ErrorNotice
        v-if="revealError"
        :code="revealError"
        @retry="showContacts"
      />
    </article>
    <div
      v-if="mediaFailed"
      class="notice notice-error"
      role="alert"
    >
      <span>{{ t('teacherHomepage.media.loadFailed') }}</span>
      <button
        type="button"
        class="btn btn-sm"
        @click="media.reload()"
      >
        {{ t('common.retry') }}
      </button>
    </div>

    <SheetDialog
      :open="complaining"
      :title="t('teacherHomepage.complaint.title')"
      :description="t('teacherHomepage.complaint.description')"
      @close="complaining = false"
    >
      <TeacherComplaintForm
        :teacher-id="teacherId"
        @done="complaining = false"
      />
    </SheetDialog>
  </section>
</template>

<style scoped>
.d-title { display: flex; align-items: center; gap: .5rem; }
.d-title svg { width: 20px; height: 20px; color: var(--accent); }
.homepage-head { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-start; }
/* The text column beside the photo takes the remaining width, so the facts grid gets several
   columns on a wide page instead of one narrow column beside the photo. */
.homepage-head > .stack-sm { flex: 1 1 22rem; min-inline-size: 0; }
.homepage-photo { flex: none; width: 112px; height: auto; max-height: 150px; object-fit: cover; border-radius: var(--radius); background: var(--fill); }
.homepage-name { font-size: 1.125rem; font-weight: 620; }
.homepage .facts { grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr)); }
.homepage-section { border-block-start: 1px solid var(--separator); padding-block-start: .75rem; }
/* The disclosure keeps native details/summary keyboard behaviour but draws the same end-side chevron
   as CollapseSection instead of the browser's triangle. */
.homepage-section summary { display: flex; align-items: center; justify-content: space-between; gap: .75rem; min-block-size: 40px; cursor: pointer; font-weight: 600; list-style: none; }
.homepage-section summary::-webkit-details-marker { display: none; }
.homepage-section summary::after { content: ""; flex: none; width: 1.125rem; height: 1.125rem; background: var(--label-3); mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") center / contain no-repeat; transition: transform .2s; }
.homepage-section[open] summary::after { transform: rotate(180deg); }
.homepage-section p { margin-block-start: .5rem; }
.homepage h3 { font-size: 1rem; font-weight: 600; }
/* In the facts the contact reveal is a quiet secondary button with a touch-sized target. */
.facts :deep(.contact-reveal) { display: inline-flex; align-items: center; min-block-size: 32px; padding: .125rem .75rem; border: 0; border-radius: var(--pill); background: var(--fill); color: var(--label); font-size: .875rem; font-weight: 550; }
.facts :deep(.contact-reveal:hover) { background: var(--fill-strong); }
@media (pointer: coarse) { .facts :deep(.contact-reveal) { min-block-size: 40px; } }
</style>
