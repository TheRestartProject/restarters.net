<script setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

// One colour of the Look card: a label, a colour picker and a hex field that
// are two ways of typing the same value, and a button that empties it (empty
// means "use the Restarters colour"). The text is what the parent keeps, so a
// half-typed value is never lost; the picker shows `fallback` while the text is
// empty or not yet a whole colour.
const props = defineProps({
  id: { type: String, required: true },
  label: { type: String, required: true },
  hint: { type: String, default: '' },
  modelValue: { type: String, default: '' },
  // The colour the picker shows while there is nothing valid to show.
  fallback: { type: String, required: true },
  // A whole, valid colour in lower-case #rrggbb, or null.
  hex: { type: String, default: null },
  // The message for a value that is typed but not acceptable.
  error: { type: String, default: '' },
  // True once the person has tried to save, so a half-typed value is reported.
  submitted: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue'])
const { t } = useI18n()

const touched = ref(false)
// "#ee4" is a whole short colour but usually the start of "#ee4411": it is not
// judged, nor expanded in the picker, until the field is left or saved.
const isShortForm = computed(() => /^#?[0-9a-f]{3}$/i.test(props.modelValue.trim()))
const settled = computed(() => touched.value || props.submitted)
const shown = computed(() => (props.error && ((props.hex && !isShortForm.value) || settled.value) ? props.error : ''))
const pickerValue = computed(() => (props.hex && (!isShortForm.value || settled.value) ? props.hex : props.fallback))
const errorId = computed(() => `${props.id}-error`)
const describedBy = computed(() => [shown.value ? errorId.value : null, props.hint ? `${props.id}-hint` : null].filter(Boolean).join(' ') || undefined)

function onPick(event) {
  emit('update:modelValue', event.target.value.toLowerCase())
}
</script>

<template>
  <div class="colour-field mb-3" role="group" :aria-labelledby="`${id}-label`">
    <label :id="`${id}-label`" class="form-label" :for="`${id}-text`">{{ label }}</label>
    <div class="d-flex flex-wrap align-items-center gap-2">
      <input
        :id="`${id}-picker`"
        type="color"
        class="form-control form-control-color colour-field__picker"
        :value="pickerValue"
        :aria-label="t('client.theme.look.picker', { label })"
        :data-testid="`${id}-picker`"
        @input="onPick"
      >
      <input
        :id="`${id}-text`"
        type="text"
        class="form-control colour-field__text"
        :class="{ 'is-invalid': shown }"
        :value="modelValue"
        :placeholder="fallback"
        autocomplete="off"
        spellcheck="false"
        :aria-invalid="shown ? 'true' : undefined"
        :aria-describedby="describedBy"
        :data-testid="`${id}-text`"
        @input="emit('update:modelValue', $event.target.value)"
        @blur="touched = true"
      >
      <button
        type="button"
        class="btn btn-outline-secondary"
        :disabled="modelValue === ''"
        :data-testid="`${id}-clear`"
        @click="emit('update:modelValue', '')"
      >
        {{ t('client.theme.look.use_default') }}
      </button>
    </div>
    <div v-if="shown" :id="errorId" class="invalid-feedback d-block" role="alert" :data-testid="`${id}-error`">
      {{ shown }}
    </div>
    <small v-if="hint" :id="`${id}-hint`" class="form-text text-muted d-block">{{ hint }}</small>
  </div>
</template>

<style scoped>
.colour-field__picker {
  width: 3.5rem;
  flex: 0 0 auto;
}

.colour-field__text {
  width: 8rem;
  font-family: monospace;
}
</style>
