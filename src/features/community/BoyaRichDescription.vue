<script setup lang="ts">
import { computed, defineComponent, h, ref, type PropType, type VNode } from 'vue'
import { useI18n } from 'vue-i18n'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import type { BoyaCourse } from './api'
import { normalizeSafeImageUrl, sanitizeRichHtmlToNodes, type RichNode } from './richDescription'

const props = defineProps<{
  blocks?: BoyaCourse['description_blocks']
  html?: string
  text?: string
}>()

const { t } = useI18n()
const nodes = computed(() => {
  if (!props.blocks?.length) return sanitizeRichHtmlToNodes(props.html)
  return props.blocks.flatMap<RichNode>((block) => {
    if (block.type === 'rich') return sanitizeRichHtmlToNodes(block.html)
    const src = normalizeSafeImageUrl(block.src)
    return src ? [{ type: 'img', src, alt: block.alt ?? '' }] : []
  })
})
const activeImage = ref<{ src: string; alt: string } | null>(null)

const RichNodeTree = defineComponent({
  name: 'RichNodeTree',
  props: {
    items: { type: Array as PropType<RichNode[]>, required: true },
  },
  emits: ['preview'],
  setup(treeProps, { emit }) {
    const renderNodes = (list: RichNode[]): (VNode | string)[] =>
      list.map((node, index) => {
        if (node.type === 'text') return node.text
        if (node.type === 'br') return h('br', { key: `br-${index}` })
        if (node.type === 'img') {
          return h(
            'button',
            {
              key: `img-${index}`,
              type: 'button',
              class: 'boya-rich-img-btn',
              'aria-label': node.alt || t('community.boya.previewDescImage'),
              onClick: () => emit('preview', { src: node.src, alt: node.alt }),
            },
            [
              h('img', {
                src: node.src,
                alt: node.alt || t('community.boya.descImageAlt'),
                loading: 'lazy',
                referrerpolicy: 'no-referrer',
                class: 'boya-rich-img',
              }),
            ],
          )
        }
        if (node.tag === 'a') {
          return h(
            'a',
            {
              key: `a-${index}`,
              href: node.href,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            renderNodes(node.children),
          )
        }
        return h(node.tag, { key: `${node.tag}-${index}` }, renderNodes(node.children))
      })

    return () => h('div', { class: 'boya-rich-prose' }, renderNodes(treeProps.items))
  },
})
</script>

<template>
  <div class="boya-rich-wrap">
    <RichNodeTree
      v-if="nodes.length"
      :items="nodes"
      @preview="activeImage = $event"
    />
    <p
      v-else-if="text"
      class="boya-rich-plain"
    >
      {{ text }}
    </p>

    <SheetDialog
      :open="Boolean(activeImage)"
      :title="activeImage?.alt || t('community.boya.previewDescImage')"
      wide
      @close="activeImage = null"
    >
      <div
        v-if="activeImage"
        class="boya-lightbox-body"
      >
        <img
          :src="activeImage.src"
          :alt="activeImage.alt || t('community.boya.descImageAlt')"
          referrerpolicy="no-referrer"
          class="boya-lightbox-img"
        >
      </div>
    </SheetDialog>
  </div>
</template>

<style scoped>
.boya-rich-wrap { color: var(--label-2); font-size: .9375rem; line-height: 1.65; overflow-wrap: anywhere; }
.boya-rich-plain { margin: 0; white-space: pre-line; }
.boya-rich-prose :deep(p) { margin: 0 0 .625rem; }
.boya-rich-prose :deep(p:last-child) { margin-bottom: 0; }
.boya-rich-prose :deep(h3),
.boya-rich-prose :deep(h4) { margin: .875rem 0 .375rem; color: var(--label); font-size: 1rem; font-weight: 650; }
.boya-rich-prose :deep(ul),
.boya-rich-prose :deep(ol) { margin: .375rem 0 .625rem; padding-inline-start: 1.35rem; }
.boya-rich-prose :deep(blockquote) { margin: .5rem 0; padding: .375rem .75rem; border-inline-start: 3px solid var(--accent); background: var(--fill); border-radius: var(--radius-sm); }
.boya-rich-prose :deep(table) { width: 100%; border-collapse: collapse; margin: .5rem 0; font-size: .875rem; }
.boya-rich-prose :deep(th),
.boya-rich-prose :deep(td) { padding: .375rem .5rem; border: 1px solid var(--separator); text-align: start; }
.boya-rich-prose :deep(a) { color: var(--accent); text-decoration: underline; }
.boya-rich-prose :deep(.boya-rich-img-btn) {
  display: inline-flex;
  margin: .5rem .5rem .5rem 0;
  padding: .375rem;
  border: 1px solid var(--separator);
  border-radius: var(--radius-sm);
  background: #ffffff;
  cursor: zoom-in;
  max-width: 100%;
}
.boya-rich-prose :deep(.boya-rich-img) {
  display: block;
  max-width: min(100%, 26rem);
  max-height: 28rem;
  width: auto;
  height: auto;
  border-radius: calc(var(--radius-sm) - 4px);
}
.boya-lightbox-body { display: grid; place-items: center; }
.boya-lightbox-img {
  max-inline-size: 100%;
  max-block-size: 72dvh;
  border-radius: var(--radius-sm);
  background: #ffffff;
  object-fit: contain;
}
</style>
