// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import ChoiceGroup from './ChoiceGroup.vue'

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
})

function mount(initial: string[]) {
  const model = ref(initial)
  const root = document.createElement('div')
  app = createApp({ render: () => h(ChoiceGroup, { label: 'Teachers', multiple: true, markLabel: 'Enrolled', modelValue: model.value, 'onUpdate:modelValue': (value: string | string[]) => { model.value = value as string[] }, options: [{ value: 'a', label: 'A', marked: true }, { value: 'b', label: 'B', marked: true }, { value: 'c', label: 'C' }] }) })
  app.mount(root)
  const choice = (label: string) => [...root.querySelectorAll('label.choice')].find((item) => item.textContent?.includes(label)) as HTMLElement
  return { model, choice }
}

it('shows selection by fill and check mark, and enrollment only as a tag', async () => {
  const { model, choice } = mount(['b'])
  // A marked option that is not chosen looks like any other unchosen option apart from its tag.
  expect(choice('A').classList.contains('chosen')).toBe(false)
  expect(choice('A').querySelector('.check-icon')).toBeNull()
  expect(choice('A').querySelector('.mark-tag')?.textContent).toBe('Enrolled')
  expect(choice('B').classList.contains('chosen')).toBe(true)
  expect(choice('B').querySelector('.check-icon')).not.toBeNull()
  expect(choice('C').querySelector('.mark-tag')).toBeNull()
  const input = choice('A').querySelector('input') as HTMLInputElement
  input.checked = true
  input.dispatchEvent(new Event('change'))
  await nextTick()
  expect(model.value).toEqual(['a', 'b'])
  expect(choice('A').querySelector('.check-icon')).not.toBeNull()
})
