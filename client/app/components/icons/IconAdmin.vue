<!--
  Ported from the inline "Administrator" gear SVG in
  resources/views/layouts/navbar.blade.php (the admin submenu header icon).
-->
<template>
  <svg width="15" height="15" viewBox="0 0 12 12" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="fill-rule:evenodd;clip-rule:evenodd;stroke-linejoin:round;stroke-miterlimit:1.414;">
    <g class="rs-fill-accent">
      <path d="M5.625 1.185a4.456 4.456 0 0 1 4.454 4.454 4.456 4.456 0 0 1-4.454 4.454 4.456 4.456 0 0 1-4.454-4.454 4.456 4.456 0 0 1 4.454-4.454zm0 2.28a2.175 2.175 0 0 1 0 4.347 2.174 2.174 0 0 1 0-4.347z" />
      <ellipse cx="4.854" cy=".162" rx=".205" ry=".162" />
      <ellipse cx="6.396" cy=".162" rx=".205" ry=".162" />
      <path d="M4.854 0h1.542v1.046H4.854z" />
      <path d="M6.601.162H4.649l-.206 1.172h2.364L6.601.162z" />
      <ellipse cx="6.396" cy="11.088" rx=".205" ry=".162" />
      <ellipse cx="4.854" cy="11.088" rx=".205" ry=".162" />
      <path d="M4.854 10.204h1.542v1.046H4.854z" />
      <path d="M4.649 11.088h1.952l.206-1.172H4.443l.206 1.172z" />
    </g>
  </svg>
</template>

<style scoped>
/* A class, not a fill attribute, so the brand colour comes from the token. */
.rs-fill-accent {
  fill: var(--rs-accent);
}
</style>
