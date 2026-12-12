<script setup lang="ts">
import { Folder, FolderOpen, Package as PackageIcon, Upload } from 'lucide-vue-next'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { withFilters } from '../../shared/pageFilters'
import type { useCourseResources } from './courseResources'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import PackagePanel from '../resources/PackagePanel.vue'
import { localName } from '../resources/api'

const props = defineProps<{
  resources: ReturnType<typeof useCourseResources>
  courseId: string
  schoolId: string
  canWriteResources: boolean
}>()
const { t, locale } = useI18n()
const format = useFormat()
const {
  resourceDir, resourceTrail, sharedBranchError, selectedResourceIds,
  coursePackage, coursePacking, resourceCapabilitiesQuery, courseDirectoriesQuery,
  courseResourcesQuery, courseResourceItems, courseResourcesStatus, courseResourcesError,
  courseDirectoriesError, resourceCapabilitiesError, visibleCourseDirectories, enterResourceDir,
  leaveResourceDir, toggleResourceSelection, loadSharedBranchRoots, createCoursePackage,
  uploadResourceLocation,
} = props.resources
const locked = computed(() => coursePacking.busy.value || coursePacking.uncertain.value)
</script>

<template>
  <div class="row course-resources-bar">
    <RouterLink
      class="btn btn-sm"
      :to="sharedBranchError && !resourceDir ? '/resources' : withFilters('/resources', { course: courseId, dir: resourceDir || undefined })"
    >
      <FolderOpen aria-hidden="true" />{{ t('academic.subject.browseAllResources') }}
    </RouterLink>
    <RouterLink
      v-if="canWriteResources"
      class="btn btn-sm btn-primary"
      :to="uploadResourceLocation"
    >
      <Upload aria-hidden="true" />{{ t('resources.upload') }}
    </RouterLink>
    <button
      v-if="selectedResourceIds.length"
      class="btn btn-sm"
      type="button"
      :disabled="locked"
      @click="createCoursePackage({ resource_ids: selectedResourceIds })"
    >
      <PackageIcon aria-hidden="true" />{{ `${t('resources.browse.downloadSelected')} (${format.number(selectedResourceIds.length)})` }}
    </button>
  </div>
  <nav
    v-if="resourceDir || resourceTrail.length"
    class="row small muted"
    :aria-label="t('resources.browse.folderPath')"
  >
    <button
      class="btn btn-sm btn-quiet"
      type="button"
      :disabled="locked"
      @click="leaveResourceDir(0)"
    >
      {{ t('resources.browse.root') }}
    </button>
    <template
      v-for="(crumb, idx) in resourceTrail"
      :key="crumb.id"
    >
      <span aria-hidden="true">/</span>
      <button
        class="btn btn-sm btn-quiet"
        type="button"
        :disabled="locked"
        @click="leaveResourceDir(idx + 1)"
      >
        {{ localName(crumb.names, locale) || t('resources.browse.currentFolder') }}
      </button>
    </template>
  </nav>
  <ErrorNotice
    v-if="resourceCapabilitiesQuery.status.value === 'error'"
    :code="resourceCapabilitiesError"
    @retry="() => resourceCapabilitiesQuery.reload()"
  />
  <MutationNotice
    :busy="coursePacking.busy.value"
    :error="coursePacking.error.value"
    :uncertain="coursePacking.uncertain.value"
    @retry="coursePacking.retry()"
  />
  <PackagePanel
    v-if="coursePackage && resourceCapabilitiesQuery.data.value"
    :pack="coursePackage.result"
    :limit="resourceCapabilitiesQuery.data.value.max_package_bytes"
    :busy="locked"
    @recreate="createCoursePackage(coursePackage.request)"
  />
  <ErrorNotice
    v-if="courseDirectoriesQuery.status.value === 'error'"
    :code="courseDirectoriesError"
    @retry="() => courseDirectoriesQuery.reload()"
  />
  <ErrorNotice
    v-else-if="sharedBranchError && !resourceDir"
    :code="sharedBranchError"
    @retry="loadSharedBranchRoots(schoolId)"
  />
  <div
    v-if="visibleCourseDirectories.length"
    class="stack-sm"
  >
    <ul class="grid related">
      <li
        v-for="dir in visibleCourseDirectories"
        :key="dir.id"
      >
        <button
          class="card card-link row"
          type="button"
          :disabled="locked"
          @click="enterResourceDir(dir)"
        >
          <Folder aria-hidden="true" />
          <span class="truncate">{{ localName(dir.names, locale) }}</span>
        </button>
      </li>
    </ul>
    <button
      v-if="Boolean(courseDirectoriesQuery.next.value)"
      class="btn btn-sm"
      type="button"
      :disabled="courseDirectoriesQuery.appending.value"
      @click="() => courseDirectoriesQuery.loadMore()"
    >
      {{ t('common.loadMore') }}
    </button>
  </div>
  <PagedState
    :status="courseResourcesStatus"
    :error="courseResourcesError"
    :count="courseResourceItems.length + visibleCourseDirectories.length"
    :next="courseResourcesQuery.next.value"
    :appending="courseResourcesQuery.appending.value"
    :empty-text="t('academic.subject.noResources')"
    @retry="() => courseResourcesQuery.reload()"
    @more="() => courseResourcesQuery.loadMore()"
  >
    <ul class="list">
      <li
        v-for="item in courseResourceItems"
        :key="item.id"
        class="card row course-resource-row"
      >
        <input
          type="checkbox"
          :checked="selectedResourceIds.includes(item.id)"
          :disabled="locked"
          :aria-label="item.current?.metadata.title || item.id"
          @change="toggleResourceSelection(item.id)"
        >
        <RouterLink
          class="course-resource-link stack-sm"
          :to="`/resources/items/${encodeURIComponent(item.id)}`"
        >
          <span class="card-title">{{ item.current?.metadata.title || item.id }}</span>
          <span
            v-if="item.current?.metadata.description"
            class="small muted truncate"
          >{{ item.current.metadata.description }}</span>
        </RouterLink>
      </li>
    </ul>
  </PagedState>
</template>

<style scoped>
.related { list-style: none; }
.course-resources-bar { justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
.course-resource-row { align-items: center; gap: .75rem; }
.course-resource-link { flex: 1; min-width: 0; text-decoration: none; color: inherit; }
</style>
