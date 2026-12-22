import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'

const base = process.env.QWB_DOCS_BASE || '/'
const repository = 'https://github.com/jlm-n/qwb'

export default defineConfig({
  title: 'QWB',
  description: 'QWB is a lightweight alternative to Radarr, Sonarr, and Prowlarr for managing qBittorrent, your media library, and release searches.',
  lang: 'en-US',
  base,
  head: [
    ['link', { rel: 'icon', href: `${base}qwb-favicon.ico` }],
    ['meta', { name: 'theme-color', content: '#6d28b8' }],
  ],
  vite: {
    css: { postcss: { plugins: [] } },
    publicDir: fileURLToPath(new URL('../../../public/', import.meta.url)),
  },
  themeConfig: {
    logo: '/qwb-icon.png',
    siteTitle: 'QWB',
    outline: { level: [2, 3] },
    nav: [
      { text: 'Documentation', link: '/guides/install', activeMatch: '/guides/' },
      { text: 'Alternative to *arr', link: '/guides/alternative-arr' },
      { text: 'Release notes', link: `${repository}/releases` },
    ],
    socialLinks: [{ icon: 'github', link: repository }],
    sidebar: {
      '/guides/': [
        {
          text: 'Getting started',
          items: [
            { text: 'Install QWB', link: '/guides/install' },
            { text: 'Configuration', link: '/guides/configuration' },
          ],
        },
        {
          text: 'Using QWB',
          items: [
            { text: 'Manage torrents', link: '/guides/torrents' },
            { text: 'Monitor qBittorrent', link: '/guides/monitoring' },
            { text: 'Manage your media library', link: '/guides/library' },
            { text: 'Search and cross-seed', link: '/guides/search' },
            { text: 'Connect an MCP client', link: '/guides/mcp' },
          ],
        },
        {
          text: 'Administration',
          items: [{ text: 'Maintenance and troubleshooting', link: '/guides/operations' }],
        },
        {
          text: 'Project',
          items: [
            { text: 'Alternative to the *arr stack', link: '/guides/alternative-arr' },
            { text: 'Comparison with qui', link: '/guides/comparatif' },
          ],
        },
      ],
    },
    search: { provider: 'local' },
    footer: { message: 'Open source under the MIT license.' },
  },
})
