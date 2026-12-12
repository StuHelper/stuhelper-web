import { effectScope, reactive, ref } from 'vue'
import { expect, it } from 'vitest'
import { useIdentityChoice } from './identityChoice'

it('invalidates external consent when the identity, school or verification path changes', () => {
  const school = ref('A')
  const form = reactive({ student_id: 'one', name: 'Test', document_number: 'example' })
  const accepted = ref(false)
  const scope = effectScope()
  const { outsideRoster, rosterMissing } = scope.run(() => useIdentityChoice(school, form, accepted))!
  for (const edit of [() => { form.name = 'Next' }, () => { school.value = 'B' }, () => { outsideRoster.value = true },
    () => { form.student_id = 'two' }, () => { form.document_number = 'other' }]) {
    accepted.value = true
    rosterMissing.value = true
    edit()
    expect(accepted.value).toBe(false)
    expect(rosterMissing.value).toBe(false)
  }
  scope.stop()
})
