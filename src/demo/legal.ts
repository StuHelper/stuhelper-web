import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { components as Legal } from '../api/legal.gen'
import type { components as Session } from '../api/session.gen'
import { validSlug, validVersion } from '../features/legal/api'

type Publication = Legal['schemas']['PublicDocument']

// The text is synthetic. The route names match the imported production documents.
const texts = {
  terms: {
    title: 'StuHelper 用户服务协议',
    body: `<h2>第一条 适用范围与确认</h2>
<p>1.1 本演示协议说明校园服务的使用方式。你主动确认后，协议成立。</p>
<p>1.2 <strong>默认勾选、浏览和沉默不作为接受协议的依据。</strong></p>
<h2>第二条 账号与安全</h2>
<p>2.1 账号限本人使用，请妥善保管登录凭据。</p>
<h2>第三条 使用校园服务</h2>
<p>登录后，可以查看校园资料与课程评价。发布内容时，请尊重他人的权利。</p>
<ul><li>使用本人账号。</li><li>发布前检查资料是否允许分享。</li></ul>
<table>
<thead><tr><th scope="col">校园服务</th><th scope="col">使用方式</th></tr></thead>
<tbody><tr><td>学习资料</td><td>在资料页浏览和分享</td></tr><tr><td>课程评价</td><td>在课程页查看与撰写</td></tr></tbody>
</table>
<p>关于演示信息的处理，请参阅<a href="/legal/privacy">隐私政策</a>。</p>`,
  },
  privacy: {
    title: 'StuHelper 隐私政策',
    body: `<h2>信息处理示例</h2>
<p>下表展示隐私政策中常见的字段、用途和管理方式。</p>
<table>
<thead><tr><th scope="col">信息</th><th scope="col">用途</th><th scope="col">管理方式</th></tr></thead>
<tbody>
<tr><td>昵称</td><td>显示公开资料</td><td>在个人中心调整展示设置</td></tr>
<tr><td>通知偏好</td><td>选择接收的提醒</td><td>在通知设置中修改</td></tr>
</tbody>
</table>`,
  },
  'review-faq': {
    title: '课程评价常见问题',
    // Same shape as the published FAQ: groups as h2, questions as h3, lists with a bold lead.
    body: `<h2>怎么写评价</h2>
<h3>该评价哪些课程？写什么？</h3>
<p>站点开放的学期里，你修读过的课程都可以评价。选择实际开课的学期和任课教师，按五个维度打分，再写下你对课程内容、作业和考核的真实感受。</p>
<p>普通的课同样值得写一条。“这门课按部就班就能过”对正在选课的同学也是有用的信息。</p>
<p>写法不限，但好评价通常有两个特点：</p>
<ul><li><strong>写具体的事实。</strong> “这门课很无聊”帮助不大；“老师会把讲义上的公式逐字读一遍，很少展开推导”就清楚得多。</li><li><strong>尽量全面。</strong> 课堂体验、作业量、考试难度、给分和课后答疑都可以写，具体的例子比结论更有用。</li></ul>
<p>轻松幽默的写法很受欢迎，前提是内容属实。</p>
<h3>我只想看分数，不想看文字</h3>
<p>分数看起来客观，但每个人对“推荐”“工作量大”的标准都不一样。文字才能说清楚一门课适合谁。</p>
<h3>请谨慎看待页面上的数字</h3>
<p>页面上的数字都来自同学自己填写：</p>
<ul><li>评价里的成绩由作者自行填报，不代表全部选课同学。</li><li>评分本身是主观感受。</li></ul>
<p>所以请把数字当作参考，重点看评价正文。</p>
<h2>基本原则</h2>
<h3>评价会立即公开吗？</h3>
<p>普通评价提交后即发布。命中内容规则的评价可能在发布后复核，或先审后发。被举报的内容会进入人工复核。</p>
<h3>署名与匿名</h3>
<p>你可以选择署名或匿名。署名时显示昵称和头像；认证信息有单独的公开选项。</p>
<h3>哪些内容不予保留？</h3>
<ol><li><strong>与课程无关的内容。</strong> 整篇只是情绪发泄、和课程无关的评价不予保留。</li><li><strong>借评价之名侵害他人的内容。</strong> 包括曝光与课程无关的个人隐私、人身攻击和诽谤。</li><li><strong>经核实严重失实的内容。</strong> 收到充分证据的举报后，我们会核实处理。</li></ol>
<h3>隐私与版权</h3>
<p>个人信息的处理方式见<a href="/legal/privacy">隐私政策</a>。你发布的内容的许可与知识产权见<a href="/legal/terms#article-8">用户服务协议第八条</a>。</p>
<h2>其他</h2>
<h3>有问题怎么联系我们</h3>
<p>可以通过页脚的反馈邮箱联系我们。教师对评价有异议时，可在教师主页提出申诉。</p>
<p><strong>以上为演示文本。</strong></p>`,
  },
  'upload-license': {
    title: 'StuHelper 资料及用户内容上传授权协议',
    body: `<h2>分享资料</h2>
<p>上传前请检查资料的来源和分享权限。演示资料可在个人中心查看。</p>`,
  },
}

type DemoSlug = keyof typeof texts
// Versions are the document number plus the publication date, as in production.
const codes: Record<DemoSlug, string> = { 'terms': 'SH-TOS', 'privacy': 'SH-PP', 'review-faq': 'SH-FAQ', 'upload-license': 'SH-UL' }

function publication(slug: DemoSlug, date: string): Publication {
  const { title, body } = texts[slug]
  const version = `${codes[slug]}-${date.replaceAll('-', '.')}`
  // Same opening as the imported templates: title, a "label value" block, then the body.
  const html = `<h1>${title}</h1>
<p>版本 ${version}<br>
修订日期 ${date}<br>
生效日期 ${date}<br>
运营主体 StuHelper 演示</p>
${slug === 'review-faq' ? '' : '<p><strong>演示文档。订立前请阅读第一条的确认方式和第二条的账号规则。</strong></p>'}
${body}`
  return {
    slug, title, version, html,
    effective_date: date,
    published_at: `${date}T00:00:00+08:00`,
    digest: bytesToHex(sha256(new TextEncoder().encode(html))),
    kind: slug === 'review-faq' ? 'help' : 'legal',
    locale: 'zh-CN',
    available_locales: ['zh-CN'],
    ...(slug === 'review-faq' ? {} : { authoritative_locale: 'zh-CN' as const }),
  }
}

const terms = publication('terms', '2026-11-01')
const privacy = publication('privacy', '2026-11-01')
const uploadLicense = publication('upload-license', '2026-11-01')
const reviewFaq = publication('review-faq', '2026-11-29')
const history = new Map<string, readonly Publication[]>([
  ['terms', [
    terms,
    publication('terms', '2026-10-01'),
    // Two pages at the public Web page size of 50.
    ...Array.from({ length: 49 }, (_, index) => publication(
      'terms', new Date(Date.UTC(2026, 8 - index, 1)).toISOString().slice(0, 10),
    )),
  ]],
  ['privacy', [privacy, publication('privacy', '2026-10-01')]],
  ['upload-license', [uploadLicense]],
  ['review-faq', [reviewFaq]],
])

// The review FAQ reading confirmation of the demo account, kept across reloads like votes.
const faqKey = 'stuhelper-demo-faq'
let faqStarted = 0
export const demoFaqConfirmed = () => typeof localStorage !== 'undefined' && localStorage.getItem(faqKey) === reviewFaq.version

export async function readingRoute(path: string, method: string, init?: RequestInit) {
  if (path !== '/legal/documents/review-faq/reading-confirmation') return
  if (method === 'GET') return Response.json(demoFaqConfirmed() ? { required: false } : { required: true, document: reviewFaq })
  if (demoFaqConfirmed()) return Response.json({ code: 'reading_not_required' }, { status: 409 })
  if (method === 'POST') {
    faqStarted ||= Date.now()
    return Response.json({ document: reviewFaq, available_at: new Date(faqStarted + 20_000).toISOString() })
  }
  if (method !== 'PUT') return Response.json({ code: 'method_not_allowed' }, { status: 405 })
  if (!faqStarted) return Response.json({ code: 'reading_not_started' }, { status: 409 })
  if (Date.now() < faqStarted + 20_000) return Response.json({ code: 'reading_too_early' }, { status: 409 })
  const input: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
  const sent = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  if (sent.version !== reviewFaq.version || sent.digest !== reviewFaq.digest) return Response.json({ code: 'reading_version_changed' }, { status: 409 })
  if (sent.scrolled_to_end !== true) return Response.json({ code: 'invalid_input' }, { status: 400 })
  localStorage.setItem(faqKey, reviewFaq.version)
  return Response.json({ version: reviewFaq.version, locale: 'zh-CN', digest: reviewFaq.digest, slug: 'review-faq', confirmed_at: new Date().toISOString() })
}

function reference(document: Publication, origin: string) {
  const { slug, version, digest } = document
  return { version, digest, url: new URL(`/legal/${slug}/versions/${version}`, origin).href }
}

export function demoUploadTerms(origin: string) {
  return { ...reference(uploadLicense, origin), document_id: 'upload-license' }
}

export function demoConsentStatus(origin: string): Session['schemas']['LegalConsentStatus'] {
  function accepted(document: Publication, receiptId: string): Session['schemas']['LegalConsentDocument'] {
    return {
      ...reference(document, origin), required: false,
      receipt: { accepted_at: '2026-11-02T00:00:00+08:00', source: 'registration', request_id: receiptId },
    }
  }
  return {
    required: false,
    documents: { terms: accepted(terms, 'a'.repeat(32)), privacy: accepted(privacy, 'b'.repeat(32)) },
  }
}

const invalid = () => Response.json({ code: 'invalid_input' }, { status: 400 })

function pageValue(values: string[], fallback: number, min: number, max: number) {
  if (values.length === 0) return fallback
  const [value] = values
  if (values.length !== 1 || value === undefined || !/^[0-9]+$/.test(value)) return
  const parsed = Number(value)
  if (parsed >= min && parsed <= max) return parsed
}

function listVersions(documents: readonly Publication[], query: URLSearchParams) {
  const limit = pageValue(query.getAll('limit'), 20, 1, 100)
  const offset = pageValue(query.getAll('offset'), 0, 0, 2_147_483_647)
  if (limit === undefined || offset === undefined) return invalid()
  const end = offset + limit
  const items = documents.slice(offset, end).map(({ html: _html, ...metadata }) => metadata)
  const page: Legal['schemas']['PublicDocumentPage'] = {
    items, ...(end < documents.length ? { next_offset: end } : {}),
  }
  return Response.json(page)
}

export function publicLegalRoute(path: string, method: string, query: URLSearchParams) {
  if (method !== 'GET') return
  const match = /^\/legal\/documents\/([^/]+)(?:\/versions(?:\/([^/]+))?)?(\/html)?$/.exec(path)
  if (!match) return
  const [, slugSegment = '', versionSegment, html] = match
  let slug: string
  let version: string | undefined
  try {
    slug = decodeURIComponent(slugSegment)
    version = versionSegment === undefined ? undefined : decodeURIComponent(versionSegment)
  } catch {
    return invalid()
  }
  if (!validSlug(slug) || (version !== undefined && !validVersion(version))) return invalid()
  const documents = history.get(slug) ?? []
  if (!version && path.endsWith('/versions')) return listVersions(documents, query)
  const document = version === undefined ? documents[0] : documents.find((item) => item.version === version)
  if (!document) return Response.json({ code: 'not_found' }, { status: 404 })
  return html
    ? new Response(document.html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    : Response.json(document)
}
