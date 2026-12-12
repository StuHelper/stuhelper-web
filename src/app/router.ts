import { myCoursesEnabled } from './features'
import { beginMorph, endMorph, pendingTitle, trackTitleClicks } from '../shared/ui/pendingTitle'
import { nextTick } from 'vue'
import { createRouter, createWebHistory, type Router, type RouteRecordRaw } from 'vue-router'
import HomeView from '../features/home/HomeView.vue'
import NotFoundView from '../features/home/NotFoundView.vue'
import { feature } from '../shared/capabilities'

declare module 'vue-router' {
  interface RouteMeta {
    /** Message key of the document title. */
    title?: string
    /** Top-level navigation section highlighted for this page. */
    section?: 'portal' | 'api' | 'store' | 'home' | 'community' | 'courses' | 'teachers' | 'resources' | 'me'
    /** Content pages need current content access; a person's own records need only a session. */
    access?: 'verified' | 'member'
    /** The path names different content, so the page never reuses another path's state. */
    remountOnPath?: boolean
    /** Path whose page continues as this one instead of remounting. */
    continuesFrom?: string
    /** Capabilities used by the page; without them the page shows as unavailable. */
    capability?: readonly string[]
    /** List page kept alive while a detail page is open, so back returns without reloading. */
    keepAlive?: boolean
  }
}

const academic = {
  directory: () => import('../features/academic/DirectoryView.vue'),
  subject: () => import('../features/academic/SubjectRoute.vue'),
  reviewLink: () => import('../features/academic/ReviewLinkView.vue'),
}

const routes: RouteRecordRaw[] = [
  { path: '/community/me', redirect: '/me' },
  { path: '/wall', redirect: '/community' },
  { path: '/verification', redirect: '/me/verification' },
  { path: '/contributions', redirect: '/me/storage' },
  { path: '/storage-accounts', redirect: to => ({ path: '/me/storage', query: { ...to.query, tab: 'accounts' } }) },
  { path: '/me/storage-accounts', redirect: to => ({ path: '/me/storage', query: { ...to.query, tab: 'accounts' } }) },
  { path: '/resources/me', redirect: '/me/resources' },
  { path: '/resources/requests', redirect: '/me/requests' },
  { path: '/', component: () => import('../features/portal/PortalView.vue'), meta: { section: 'portal' } },
  // Published legal documents are public. A fixed version is what a consent record links to.
  { path: '/legal/:slug', component: () => import('../features/legal/LegalView.vue'), props: (route) => ({ slug: String(route.params.slug) }), meta: { title: 'legal.title' } },
  { path: '/legal/:slug/versions', component: () => import('../features/legal/LegalView.vue'), props: (route) => ({ slug: String(route.params.slug), history: true }), meta: { title: 'legal.history' } },
  { path: '/legal/:slug/versions/:version', component: () => import('../features/legal/LegalView.vue'), props: (route) => ({ slug: String(route.params.slug), version: String(route.params.version) }), meta: { title: 'legal.title' } },
  { path: '/campus', component: HomeView, meta: { title: 'nav.campus', section: 'home' } },
  { path: '/community', component: () => import('../features/community/CommunityView.vue'), meta: { capability: [feature.communityPosts], keepAlive: true, access: 'verified', title: 'nav.community', section: 'community' } },
  { path: '/community/posts/:id', component: () => import('../features/community/CommunityPostView.vue'), props: true, meta: { capability: [feature.communityPosts], remountOnPath: true, access: 'verified', title: 'nav.community', section: 'community' } },
  { path: '/community/boya/:id', component: () => import('../features/community/BoyaCourseDetailView.vue'), props: true, meta: { capability: [feature.communityPosts], remountOnPath: true, access: 'verified', title: 'community.channels.boya', section: 'community' } },
  { path: '/community/boya/:id/attendance', component: () => import('../features/community/BoyaAttendanceSubmitView.vue'), props: true, meta: { capability: [feature.communityPosts, feature.communityPostsWrite], remountOnPath: true, access: 'verified', title: 'community.boya.addAttendanceBtn', section: 'community' } },
  { path: '/newapi', component: () => import('../features/portal/ProductView.vue'), props: { product: 'api' }, meta: { remountOnPath: true, section: 'api' } },
  { path: '/store', component: () => import('../features/portal/ProductView.vue'), props: { product: 'store' }, meta: { remountOnPath: true, section: 'store' } },
  { path: '/courses', component: academic.directory, props: { kind: 'course' }, meta: { capability: [feature.catalog], remountOnPath: true, keepAlive: true, access: 'verified', title: 'nav.courses', section: 'courses' } },
  { path: '/schools/:schoolId/courses', component: academic.directory, props: (route) => ({ kind: 'course', schoolId: String(route.params.schoolId) }), meta: { capability: [feature.catalog], remountOnPath: true, keepAlive: true, access: 'verified', title: 'nav.courses', section: 'courses' } },
  { path: '/teachers', component: academic.directory, props: { kind: 'teacher' }, meta: { capability: [feature.catalog], remountOnPath: true, keepAlive: true, access: 'verified', title: 'nav.teachers', section: 'teachers' } },
  { path: '/courses/:id', component: academic.subject, props: (route) => ({ kind: 'course', address: String(route.params.id) }), meta: { capability: [feature.catalog], access: 'verified', title: 'academic.course', section: 'courses' } },
  { path: '/teachers/:id', component: academic.subject, props: (route) => ({ kind: 'teacher', address: String(route.params.id) }), meta: { capability: [feature.catalog], access: 'verified', title: 'academic.teacher', section: 'teachers' } },
  { path: '/courses/id/:id', component: academic.subject, props: (route) => ({ kind: 'course', address: String(route.params.id), reference: true }), meta: { capability: [feature.catalog], access: 'verified', title: 'academic.course', section: 'courses' } },
  { path: '/teachers/id/:id', component: academic.subject, props: (route) => ({ kind: 'teacher', address: String(route.params.id), reference: true }), meta: { capability: [feature.catalog], access: 'verified', title: 'academic.teacher', section: 'teachers' } },
  // Offering and teaching-class pages are closed; old links land on the course directory.
  { path: '/offerings/:id', redirect: '/courses' },
  { path: '/classes/:id', redirect: '/courses' },
  { path: '/reviews/:id', component: academic.reviewLink, props: true, meta: { capability: [feature.reviews], access: 'verified', title: 'academic.discussion', section: 'courses' } },
  { path: '/resources', component: () => import('../features/resources/BrowseView.vue'), meta: { capability: [feature.resources], keepAlive: true, access: 'verified', title: 'nav.resources', section: 'resources' } },
  { path: '/resources/new', component: () => import('../features/resources/EditorView.vue'), meta: { capability: [feature.resources, feature.resourcesWrite], remountOnPath: true, access: 'verified', title: 'resources.upload', section: 'resources' } },
  { path: '/resources/items/:id', component: () => import('../features/resources/DetailView.vue'), props: true, meta: { capability: [feature.resources], remountOnPath: true, access: 'member', title: 'resources.detailTitle', section: 'resources' } },
  { path: '/resources/items/:id/edit', component: () => import('../features/resources/EditorView.vue'), props: true, meta: { capability: [feature.resources, feature.resourcesWrite], remountOnPath: true, continuesFrom: '/resources/new', access: 'member', title: 'resources.edit', section: 'resources' } },
  // Accepting the current user agreement and privacy policy; pages that need an account show the same form in place.
  { path: '/consent', component: () => import('../features/account/ConsentView.vue'), meta: { title: 'consent.title', section: 'me' } },
  { path: '/me', component: () => import('../features/account/OverviewView.vue'), meta: { title: 'me.title', section: 'me' } },
  { path: '/me/reviews', component: () => import('../features/academic/MyReviewsView.vue'), meta: { capability: [feature.reviews], access: 'member', title: 'me.reviews', section: 'me' } },
  { path: '/me/reading-access', component: () => import('../features/guard/ReadingAccessView.vue'), meta: { capability: [feature.guard], access: 'member', title: 'academic.readingAccess.title', section: 'me' } },
  { path: '/me/reviews/entries/:id', component: () => import('../features/academic/OwnEntryView.vue'), props: true, meta: { capability: [feature.reviews], access: 'member', title: 'me.reviews', section: 'me' } },
  { path: '/me/membership', component: () => import('../features/wallet/MembershipView.vue'), meta: { capability: [feature.membership], access: 'member', title: 'membership.title', section: 'me' } },
  { path: '/me/wallet', component: () => import('../features/wallet/WalletView.vue'), meta: { capability: [feature.wallet], access: 'member', title: 'wallet.title', section: 'me' } },
  { path: '/me/apps', component: () => import('../features/open-platform/GrantsView.vue'), meta: { capability: [feature.openPlatform], access: 'member', title: 'platform.grants.title', section: 'me' } },
  { path: '/me/developer', component: () => import('../features/open-platform/DeveloperView.vue'), meta: { capability: [feature.openPlatform], access: 'member', title: 'platform.developer.title', section: 'me' } },
  { path: '/oauth/authorize', component: () => import('../features/open-platform/ConsentView.vue'), meta: { capability: [feature.openPlatform], access: 'member', title: 'platform.consent.title' } },
  { path: '/search', component: () => import('../features/search/SearchView.vue'), meta: { keepAlive: true, capability: [feature.search], access: 'verified', title: 'search.title' } },
  { path: '/popular', component: () => import('../features/search/PopularView.vue'), meta: { keepAlive: true, capability: [feature.search], access: 'verified', title: 'search.popular.title', section: 'courses' } },
  { path: '/compare', component: () => import('../features/search/CompareView.vue'), meta: { capability: [feature.catalog, feature.reviews], access: 'verified', title: 'search.compare.title', section: 'courses' } },
  { path: '/me/votes', component: () => import('../features/search/MyVotesView.vue'), meta: { capability: [feature.reviews], access: 'member', title: 'search.votes.title', section: 'me' } },
  { path: '/notifications', component: () => import('../features/notifications/NotificationsView.vue'), meta: { capability: [feature.notifications], access: 'member', title: 'notifications.title', section: 'me' } },
  { path: '/me/favorites', component: () => import('../features/favorites/FavoritesView.vue'), meta: { capability: [feature.favorites], access: 'member', title: 'favorites.title', section: 'me' } },
  { path: '/me/groups', component: () => import('../features/groups/MyGroupsView.vue'), meta: { capability: [feature.groups], access: 'member', title: 'groups.title', section: 'me' } },
  // The QQ callback renders even after the session expired, so the page can say so and link back.
  { path: '/me/qq/callback', component: () => import('../features/qq/QqCallbackView.vue'), meta: { capability: [feature.qq], title: 'qq.callback.title', section: 'me' } },
  { path: '/me/resources', component: () => import('../features/resources/MyResourcesView.vue'), meta: { capability: [feature.resources], access: 'member', title: 'me.resources', section: 'me' } },
  myCoursesEnabled
    ? { path: '/me/courses', component: () => import('../features/academic/MyCoursesView.vue'), meta: { access: 'member', title: 'courses.title', section: 'me' } }
    : { path: '/me/courses', redirect: '/me' },
  { path: '/me/requests', component: () => import('../features/resources/RequestsView.vue'), meta: { capability: [feature.resources], access: 'member', title: 'me.requests', section: 'me' } },
  { path: '/profiles/closed', component: () => import('../features/account/ClosedProfile.vue'), meta: { title: 'profile.closedTitle' } },
  { path: '/profiles/:id', component: () => import('../features/account/PublicProfileView.vue'), props: true, meta: { capability: [feature.publicProfile], title: 'profile.publicTitle' } },
  { path: '/me/profile', component: () => import('../features/account/ProfileView.vue'), meta: { access: 'member', title: 'profile.title', section: 'me' } },
  { path: '/me/account', component: () => import('../features/account/SecurityView.vue'), meta: { access: 'member', title: 'security.title', section: 'me' } },
  { path: '/me/privacy', component: () => import('../features/account/PrivacyView.vue'), meta: { access: 'member', title: 'privacy.title', section: 'me' } },
  { path: '/me/account/identity', component: () => import('../features/verification/VerificationView.vue'), props: { scope: 'identity' }, meta: { remountOnPath: true, title: 'verification.identityTitle', section: 'me' } },
  { path: '/me/verification', component: () => import('../features/verification/VerificationView.vue'), meta: { remountOnPath: true, title: 'verification.unified.title', section: 'me' } },
  { path: '/me/storage', component: () => import('../features/storage/ContributionsView.vue'), meta: { title: 'nav.contributions', section: 'me' } },
  { path: '/me/verification/school-data', component: () => import('../features/verification/SchoolDataView.vue'), meta: { title: 'verification.schoolData.title', section: 'me' } },
  { path: '/me/verification/teacher', component: () => import('../features/verification/TeacherView.vue'), meta: { title: 'verification.unified.title', section: 'me' } },
  // Literal path first, so a request receipt is not read as a teacher id.
  { path: '/me/teacher-homepage/requests/:requestId', component: () => import('../features/academic/TeacherHomepageReceiptView.vue'), props: (route) => ({ requestId: String(route.params.requestId) }), meta: { access: 'member', title: 'teacherHomepage.receipt.title', section: 'me' } },
  { path: '/me/teacher-homepage/:teacherId', component: () => import('../features/academic/TeacherHomepageManageView.vue'), props: (route) => ({ teacherId: String(route.params.teacherId) }), meta: { remountOnPath: true, access: 'member', title: 'teacherHomepage.manage', section: 'me' } },
  { path: '/verification/capture', component: () => import('../features/verification/CaptureView.vue'), meta: { title: 'verification.capture.title', section: 'me' } },
  { path: '/:pathMatch(.*)*', component: NotFoundView, meta: { title: 'notFound.title' } },
]

/** A list reloads after going back, so wait briefly until the page is tall enough. */
function restore(top: number) {
  return new Promise<{ top: number }>((resolve) => {
    const started = Date.now()
    const check = () => {
      if (document.documentElement.scrollHeight >= top + window.innerHeight || Date.now() - started > 1500) resolve({ top })
      else requestAnimationFrame(check)
    }
    check()
  })
}

/**
 * Cross-fade between pages with the View Transitions API. The browser keeps a
 * snapshot of the old page until the new one is in the DOM, so no blank frame
 * appears. Query-only changes such as tabs and filters stay in place, and
 * browsers without the API switch directly.
 */
function installPageTransition(router: Router) {
  trackTitleClicks()
  const completions = new WeakMap<object, () => void>()
  router.afterEach(to => { completions.get(to)?.(); completions.delete(to) })
  router.onError((_, to) => { completions.get(to)?.(); completions.delete(to) })
  router.beforeResolve((to, from) => {
    if (to.path === from.path || !from.matched.length || !document.startViewTransition) return
    return new Promise<void>((proceed) => {
      const navigated = new Promise<void>(resolve => completions.set(to, resolve))
      beginMorph(to.path)
      const transition = document.startViewTransition(async () => {
        proceed()
        await navigated
        endMorph()
        await nextTick()
      })
      // A skipped transition still updates the page, so its rejection is not a failure.
      transition.ready.catch(() => undefined)
      transition.finished.finally(() => { pendingTitle.value = '' }).catch(() => undefined)
    })
  })
}

export function createAppRouter() {
  const router = createRouter({
    history: createWebHistory(),
    routes,
    // Fragments are reserved strictly for in-page anchors (#article-8, #review-id).
    // Filter and tab query updates on the same path keep the current scroll position.
    scrollBehavior: (to, from, saved) => (saved ? restore(saved.top) : /^#[\w-]+$/.test(to.hash) ? { el: to.hash, behavior: 'smooth' } : to.path === from.path ? false : { top: 0 }),
  })
  installPageTransition(router)
  return router
}
