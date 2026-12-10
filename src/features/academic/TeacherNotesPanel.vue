<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { ApiError } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useMutation, useRequestScope, useScopedInfiniteQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { useAcademic, type TeacherNoteInput } from './api'

const props = defineProps<{ courseId: string; visible: boolean }>()
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const capabilities = useCapabilities()
const write = useMutation()
const lifecycle = useRequestScope()
let lifetime: AbortSignal
const fields = ['assessment', 'references', 'office_hours'] as const
const confirming = ref(false)
const draft = ref<TeacherNoteInput>()
let initialDraft: TeacherNoteInput | undefined
let staleAfterWrite = false
const notes = useScopedInfiniteQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'teacher-notes', props.courseId],
  async (after, signal) => {
    try {
      const page = await api.teacherNotes(props.courseId, after, signal)
      if (!signal.aborted && !page.can_edit) resetEditor()
      return page
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && error.denied) {
        resetEditor()
      }
      throw error
    }
  },
  { enabled: computed(() => props.visible), staleTime: staleTimes.detail },
)
const canEditNote = computed(() => {
  if (notes.error.value) return false
  const pages = notes.pages.value
  return pages.length > 0 && Boolean(pages[pages.length - 1]?.can_edit)
})
watch(canEditNote, (allowed) => {
  if (!allowed) resetEditor()
})
const showNotes = computed(() => !!(notes.error.value || notes.items.value.length || notes.next.value))
const mine = computed(() => notes.items.value.find((note) => note.mine))
const canEdit = computed(() => canEditNote.value && capabilities.has(feature.reviewsWrite))
const dirty = computed(() => {
  const input = draft.value
  return !!input && fields.some((field) => input[field] !== initialDraft?.[field])
})
const locked = computed(() => write.busy.value || write.uncertain.value)
useLeaveGuard(() => {
  if (write.uncertain.value) return t('common.leaveUncertain')
  return dirty.value || write.busy.value ? t('common.leaveUnsaved') : ''
})
const maxLength = 2000
const cleaned = computed(() => draft.value && {
  revision: draft.value.revision,
  assessment: draft.value.assessment.trim(),
  references: draft.value.references.trim(),
  office_hours: draft.value.office_hours.trim(),
})
const canSave = computed(() => {
  const input = cleaned.value
  return canEdit.value && input && fields.some((field) => input[field]) && fields.every((field) => [...input[field]].length <= maxLength)
})

function resetEditor() {
  draft.value = undefined
  initialDraft = undefined
  confirming.value = false
}

watch(() => props.courseId, () => {
  lifetime = lifecycle.start()
  resetEditor()
  staleAfterWrite = false
}, { immediate: true })

watch(() => props.visible, (visible) => {
  if (!visible && !locked.value) confirming.value = false
  if (visible && staleAfterWrite) {
    staleAfterWrite = false
    void notes.reload()
  }
})

function edit() {
  const note = mine.value
  initialDraft = { revision: note?.revision ?? 0, assessment: note?.assessment ?? '', references: note?.references ?? '', office_hours: note?.office_hours ?? '' }
  draft.value = { ...initialDraft }
  write.dismiss()
}

async function save() {
  const input = cleaned.value
  if (!input || !canSave.value || locked.value) return
  const courseId = props.courseId
  const signal = lifetime
  await write.run(`course-note:${courseId}:save`, input, async (body, key) => {
    const result = await api.saveTeacherNote(courseId, body, key)
    if (!signal.aborted) {
      draft.value = undefined
      if (props.visible) void notes.reload()
      else staleAfterWrite = true
    }
    return result
  })
}

async function remove() {
  const note = mine.value
  if (!note || !canEdit.value || locked.value) return
  const courseId = props.courseId
  const signal = lifetime
  await write.run(`course-note:${courseId}:remove`, note.revision, async (revision, key) => {
    await api.removeTeacherNote(courseId, revision, key)
    if (!signal.aborted) {
      confirming.value = false
      if (props.visible) void notes.reload()
      else staleAfterWrite = true
    }
  })
}
</script>

<template>
  <section
    v-if="showNotes || canEdit"
    v-show="visible"
    class="card stack"
    :aria-label="t('academic.teacherNotes.title')"
  >
    <h2>{{ t('academic.teacherNotes.title') }}</h2>
    <PagedState
      v-if="showNotes"
      :status="notes.status.value"
      :error="notes.error.value"
      :count="notes.items.value.length"
      :next="notes.next.value"
      :appending="notes.appending.value"
      @retry="notes.next.value ? notes.loadMore() : notes.reload()"
      @more="notes.loadMore"
    >
      <template #empty>
        <span hidden />
      </template>
      <article
        v-for="note in notes.items.value"
        :key="note.teacher_id"
        class="note stack-sm"
      >
        <div class="row-between">
          <div class="row">
            <h3 dir="auto">
              {{ note.teacher_name }}
            </h3>
            <StatusTag tone="success">
              {{ t('academic.disclosure.labels.teacher') }}
            </StatusTag>
          </div>
          <time :datetime="note.updated_at">{{ format.dateTime(note.updated_at) }}</time>
        </div>
        <dl class="facts">
          <div
            v-for="field in fields.filter((field) => note[field])"
            :key="field"
          >
            <dt>{{ t(`academic.teacherNotes.fields.${field}`) }}</dt>
            <dd
              class="prewrap ugc"
              dir="auto"
            >
              {{ note[field] }}
            </dd>
          </div>
        </dl>
      </article>
    </PagedState>

    <form
      v-if="draft && canEdit"
      class="stack"
      @submit.prevent="save"
    >
      <label
        v-for="field in fields"
        :key="field"
        class="field"
      >
        <span class="field-label">{{ t(`academic.teacherNotes.fields.${field}`) }}</span>
        <textarea
          v-model="draft[field]"
          class="textarea"
          rows="3"
          dir="auto"
          :disabled="locked"
          :aria-invalid="[...draft[field]].length > maxLength || undefined"
        />
      </label>
      <div class="row">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="locked || !canSave"
        >
          {{ t('common.save') }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="locked"
          @click="draft = undefined; write.dismiss()"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>
    <div
      v-else-if="canEdit"
      class="row"
    >
      <button
        class="btn"
        type="button"
        @click="edit"
      >
        {{ t('academic.teacherNotes.edit') }}
      </button>
      <button
        v-if="mine"
        class="btn btn-ghost"
        type="button"
        @click="confirming = true; write.dismiss()"
      >
        {{ t('academic.teacherNotes.remove') }}
      </button>
    </div>
    <MutationNotice
      v-if="!confirming"
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      @retry="write.retry"
    />
    <ConfirmDialog
      :open="visible && confirming"
      :title="t('academic.teacherNotes.remove')"
      :message="t('academic.teacherNotes.confirmRemove')"
      :confirm-label="t('academic.teacherNotes.remove')"
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      danger
      @retry="write.retry"
      @confirm="remove"
      @cancel="confirming = false"
    />
  </section>
</template>

<style scoped>
.note { border-block-end: 1px solid var(--separator); padding-block-end: .75rem; }
.note time { color: var(--label-2); font-size: .875rem; }
</style>
