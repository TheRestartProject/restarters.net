<script setup>
import { computed } from 'vue'
import moment from 'moment'
import { useSsoBridge } from '~/composables/useSsoBridge.js'

// One Talk topic row (legacy resources/js/components/DiscourseTopic.vue): the
// title links to the Discourse topic, a category badge (colour dot + name)
// sits below, and the comment count + "created ... ago" show on desktop.
// Both links go through Talk's SSO (useSsoBridge's followTalkLink) so that someone
// not yet logged in to Talk is logged in on the way, rather than shown
// "Access Denied" for a topic that needs an account (#966).
const props = defineProps({
  topic: { type: Object, required: true },
  discourseBaseUrl: { type: String, default: '' },
})

const { followTalkLink } = useSsoBridge()

// /t/{slug}/{id}: with the id Discourse can go straight to the topic, rather
// than first looking the slug up.
const url = computed(() => `${props.discourseBaseUrl}/t/${props.topic.slug}/${props.topic.id}`)

// Legacy used discourseBaseUrl + category.topic_url (a relative path Discourse
// supplies); guard the whole href when either piece is missing.
const categoryUrl = computed(() => {
  const path = props.topic.category?.topic_url
  return path ? `${props.discourseBaseUrl}${path}` : null
})

const ago = computed(() => (props.topic.created_at ? moment(props.topic.created_at).fromNow() : ''))
</script>

<template>
  <tr class="talk-topic" :data-testid="`talk-topic-${topic.id}`">
    <td class="talk-topic__main">
      <a :href="url" :data-testid="`talk-topic-link-${topic.id}`" @click="followTalkLink($event, url)">{{ topic.title }}</a>
      <div v-if="topic.category">
        <a class="talk-topic__badge" :href="categoryUrl" @click="followTalkLink($event, categoryUrl)">
          <span class="talk-topic__badge-dot" :style="{ backgroundColor: `#${topic.category.color}` }" />
          <span class="talk-topic__badge-name">{{ topic.category.name }}</span>
        </a>
      </div>
    </td>
    <td class="d-none d-md-table-cell text-center">{{ topic.posts_count }}</td>
    <td class="d-none d-md-table-cell text-center">{{ ago }}</td>
  </tr>
</template>

<style scoped lang="scss">
// develop's DiscourseTopic.vue: .topic { border: 0; background-color: white;
// padding: 10px; } plus a comic-card hover (border + offset box-shadow),
// paired with DashboardWhatsHappening.vue's border-spacing on the table so
// each row reads as its own card.
.talk-topic {
  background-color: var(--rs-paper);
  padding: 10px;
  border: 0;

  &:hover {
    border: 1px solid var(--rs-edge);
    box-shadow:
      5px 5px 0 0,
      1px 1px 0 0 inset,
      -1px -1px 0 0 inset;
  }
}

.talk-topic__main {
  word-break: break-word;
  color: var(--rs-ink);

  > a {
    color: var(--rs-ink);
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }
}

.talk-topic__badge {
  display: inline-flex;
  align-items: baseline;
  font-size: 0.87em;
  font-weight: bold;
  white-space: nowrap;
  text-decoration: none;
}

.talk-topic__badge-dot {
  flex: 0 0 auto;
  width: 9px;
  height: 9px;
  margin-right: 5px;
  display: inline-block;
}

.talk-topic__badge-name {
  color: #646464;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  font-size: 90%;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
