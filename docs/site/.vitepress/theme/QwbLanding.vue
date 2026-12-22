<script setup>
import { computed, ref } from 'vue'
import { withBase } from 'vitepress'
import { version } from '../../../../package.json'
import libraryScreenshot from './screenshots/library.jpg'
import searchScreenshot from './screenshots/search.jpg'
import torrentsScreenshot from './screenshots/torrents.jpg'

const previews = [
  {
    label: 'Torrents',
    image: torrentsScreenshot,
    alt: 'The QWB Torrents table with download progress, grouped copies, and tracker alerts.',
    detail: 'See download progress, tracker alerts, and cross-seeded copies together.',
  },
  {
    label: 'TV library',
    image: libraryScreenshot,
    alt: 'A QWB show page with its poster, season table, and separate local file and torrent statuses.',
    detail: 'See which episodes are on disk, which torrents are linked, and what is missing.',
  },
  {
    label: 'Release search',
    image: searchScreenshot,
    alt: 'The Find torrents drawer with detected provider IDs, quality filters, and releases from three trackers.',
    detail: 'Compare releases across trackers by resolution, codec, HDR, and release group.',
  },
]

const selected = ref(0)
const preview = computed(() => previews[selected.value])

const featureGuides = [
  {
    title: 'Manage qBittorrent',
    description: 'Filter by status or tracker, group copies, and rename files in bulk using a regular expression or filenames from another torrent.',
    link: '/guides/torrents',
    action: 'Torrent guide',
    marker: 'torrent',
  },
  {
    title: 'Track movies and shows',
    description: 'Match your files to TMDB or TVDB, find missing episodes, and follow upcoming releases in the calendar and watchlist.',
    link: '/guides/library',
    action: 'Media library guide',
    marker: 'library',
  },
  {
    title: 'Find a release',
    description: 'Search multiple trackers by title, provider ID, or episode. Add a release to the right folder or verify a copy before cross-seeding.',
    link: '/guides/search',
    action: 'Search guide',
    marker: 'search',
  },
]
</script>

<template>
  <div class="qwb-landing">
    <section class="qwb-hero" aria-labelledby="qwb-hero-title">
      <div class="qwb-container qwb-hero-grid">
        <div class="qwb-hero-copy">
          <h1 id="qwb-hero-title">Your torrents. <span>Your media library.</span></h1>
          <p>A lightweight alternative to Radarr, Sonarr, and Prowlarr. Track movies and TV shows, find releases, and manage qBittorrent from one self-hosted service.</p>
          <div class="qwb-hero-actions">
            <a class="qwb-button qwb-button-primary" :href="withBase('/guides/install.html')">Install QWB <span aria-hidden="true">→</span></a>
            <a class="qwb-button qwb-button-secondary" :href="withBase('/guides/torrents.html')">Read the docs</a>
          </div>
          <p class="qwb-platforms">Docker and Unraid · amd64 and arm64</p>
        </div>

        <figure class="qwb-demo" aria-label="QWB screenshots">
          <div class="qwb-demo-toolbar">
            <div class="qwb-demo-switcher" role="group" aria-label="Screenshot view">
              <button
                v-for="(item, index) in previews"
                :key="item.label"
                type="button"
                :aria-pressed="selected === index"
                @click="selected = index"
              >{{ item.label }}</button>
            </div>
            <a :href="preview.image" target="_blank" rel="noopener">Full size <span aria-hidden="true">↗</span></a>
          </div>
          <div class="qwb-demo-image">
            <img :src="preview.image" :alt="preview.alt">
          </div>
          <figcaption class="qwb-demo-caption">
            <span aria-live="polite">{{ preview.detail }}</span>
            <span>QWB with sample data</span>
          </figcaption>
        </figure>
      </div>
    </section>

    <section class="qwb-container qwb-features" aria-labelledby="qwb-feature-title">
      <h2 id="qwb-feature-title">From tracker to local file</h2>
      <div class="qwb-feature-grid">
        <article v-for="guide in featureGuides" :key="guide.title" class="qwb-feature">
          <span class="qwb-feature-mark" :data-marker="guide.marker" aria-hidden="true"></span>
          <h3>{{ guide.title }}</h3>
          <p>{{ guide.description }}</p>
          <a :href="withBase(guide.link + '.html')">{{ guide.action }} <span aria-hidden="true">→</span></a>
        </article>
      </div>
    </section>

    <section class="qwb-container qwb-extra" aria-label="Media analysis and deployment">
      <div class="qwb-more">
        <h2>Media analysis and integrations</h2>
        <p>Inspect audio tracks, subtitles, codecs, and Dolby Vision or HDR10+ plots. Connect an MCP client to query your library and manage torrents.</p>
        <div class="qwb-links">
          <a :href="withBase('/guides/library.html#inspect-a-video-file')">MediaInfo and HDR plots <span aria-hidden="true">→</span></a>
          <a :href="withBase('/guides/mcp.html')">MCP integration <span aria-hidden="true">→</span></a>
        </div>
      </div>
      <div class="qwb-install-card">
        <h2>Run QWB on your server</h2>
        <p>The installation guide covers Docker Compose, the Unraid template, passkeys, and keeping your data between upgrades.</p>
        <pre><code>docker pull ghcr.io/jlm-n/qwb:{{ version }}</code></pre>
        <a :href="withBase('/guides/install.html')">Open the installation guide <span aria-hidden="true">→</span></a>
      </div>
    </section>
  </div>
</template>
