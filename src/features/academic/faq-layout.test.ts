// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { layoutFaq } from './faq-layout'

const text = (html: string) => {
  const holder = document.createElement('div')
  holder.innerHTML = html
  return holder.textContent?.replace(/\s+/g, '') ?? ''
}

const published = `<h1>课程评价常见问题</h1>
<p>版本 SH-FAQ-1<br>
修订日期 2026-11-29</p>
<h2>怎么写评价</h2>
<h3>写什么？</h3>
<p>普通的课同样值得写一条。“这门课按部就班就能过”很有用，“推荐”只是一个词。</p>
<ul><li><strong>写具体的事实。</strong> 例子。</li><li><strong>尽量全面。</strong> 例子。</li></ul>
<h3>看分数</h3>
<ul><li>评分是主观感受。</li><li><strong>只看</strong>分数不够。</li></ul>
<h2>基本原则</h2>
<h3>隐私</h3>
<p>见<a href="/legal/privacy">“隐私政策全文与附录说明”</a>。</p>`

it('numbers the questions under their groups and keeps every character of the text', () => {
  const layout = layoutFaq(published, 'SH-FAQ-1')
  expect(layout.headings).toEqual([
    { id: 'faq-group-1', text: '怎么写评价', kind: 'group' },
    { id: 'faq-question-1', text: '写什么？', kind: 'question', number: 1 },
    { id: 'faq-question-2', text: '看分数', kind: 'question', number: 2 },
    { id: 'faq-group-2', text: '基本原则', kind: 'group' },
    { id: 'faq-question-3', text: '隐私', kind: 'question', number: 3 },
  ])
  // Only the leading title and version lines go, as on the legal pages.
  const body = published.replace(/<h1>.*?<\/h1>\s*<p>版本[\s\S]*?<\/p>/, '')
  expect(text(layout.html)).toBe(text(body))

  const page = document.createElement('div')
  page.innerHTML = layout.html
  const sections = [...page.querySelectorAll('section.faq-question')]
  expect(sections.map((section) => section.getAttribute('aria-labelledby'))).toEqual(['faq-question-1', 'faq-question-2', 'faq-question-3'])
  expect(sections[0]?.querySelectorAll(':scope > p, :scope > ul')).toHaveLength(2)
  expect(page.querySelector('#faq-group-2')?.parentElement).toBe(page)
  // Lists whose items all open with a bold lead become point blocks; a mixed list stays plain.
  expect([...page.querySelectorAll('ul')].map((list) => list.classList.contains('faq-points'))).toEqual([true, false])
  // Long quoted examples get a wrapper; short terms and link text stay as they are.
  expect([...page.querySelectorAll('.faq-quote')].map((quote) => quote.textContent)).toEqual(['“这门课按部就班就能过”'])
  expect(page.querySelector('a')?.outerHTML).toBe('<a href="/legal/privacy">“隐私政策全文与附录说明”</a>')
})

it('treats h2 headings as the questions when the text has no h3', () => {
  const layout = layoutFaq('<h2>第一问</h2><p>答。</p><h2>第二问</h2><p>答。</p>', 'v1')
  expect(layout.headings.map(({ kind, number }) => [kind, number])).toEqual([['question', 1], ['question', 2]])
  expect(layout.html).toContain('<section class="faq-question" aria-labelledby="faq-question-2"><h2 id="faq-question-2" tabindex="-1" class="faq-question-title">第二问</h2><p>答。</p></section>')
})

it('drops the colon between a card lead and its text, in either position', () => {
  const html = `<h2>组</h2><h3>题</h3><ul><li><strong>饱含事实</strong>： “A 课很无聊”不算好评价。</li><li><strong>Facts:</strong> keep them.</li><li><strong>إنصاف</strong>: نص</li></ul><p><strong>不是。</strong>：正文冒号保留</p>`
  const page = document.createElement('div')
  page.innerHTML = layoutFaq(html, 'v').html
  expect([...page.querySelectorAll('.faq-points > li')].map((item) => item.textContent)).toEqual(['饱含事实“A 课很无聊”不算好评价。', 'Facts keep them.', 'إنصافنص'])
  // Outside the cards the text keeps every character.
  expect(page.querySelector('p')?.textContent).toBe('不是。：正文冒号保留')
})
