import { ref, watch, type Ref } from 'vue'

export function useIdentityChoice(
  school: Ref<string>,
  form: { student_id: string; name: string; document_number: string },
  accepted: Ref<boolean>,
) {
  const outsideRoster = ref(false)
  const rosterMissing = ref(false)
  watch([outsideRoster, school, () => form.student_id, () => form.name, () => form.document_number], () => {
    accepted.value = false
    rosterMissing.value = false
  }, { flush: 'sync' })
  return { outsideRoster, rosterMissing }
}
