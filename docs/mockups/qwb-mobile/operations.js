(() => {
  const { screen, i, nav, btn, pill, row, page, sub, progress, field, pager } = window.QWB

  const groups = { operations: 'qBittorrent', account: 'Compte et réglages' }
  const periods = {
    minute: {
      label: 'Minute', window: '24 hours', download: [25, 30, 79, 45, 28, 54, 72, 89, 46, 34, 68, 61], upload: [31, 51, 45, 64, 81, 60, 67, 55, 62, 46, 65, 73],
      downloadStats: ['2.1 MB/s', '31.6 MB/s', '88 MB/s'], uploadStats: ['830 KB/s', '5.1 MB/s', '10.7 MB/s'],
    },
    hour: {
      label: 'Hour', window: '7 days', download: [20, 33, 54, 37, 46, 71, 64, 46, 57, 86, 74, 62], upload: [61, 58, 31, 33, 40, 63, 76, 63, 69, 81, 67, 57],
      downloadStats: ['1.2 MB/s', '28.4 MB/s', '96 MB/s'], uploadStats: ['580 KB/s', '4.8 MB/s', '12.1 MB/s'],
    },
    day: {
      label: 'Day', window: '60 days', download: [22, 38, 74, 69, 60, 41, 54, 82, 77, 65, 53, 68], upload: [40, 35, 38, 46, 65, 51, 72, 57, 51, 76, 80, 78],
      downloadStats: ['460 KB/s', '24.6 MB/s', '110 MB/s'], uploadStats: ['220 KB/s', '4.1 MB/s', '14.4 MB/s'],
    },
  }

  function chart(title, values, tone, summary, direction) {
    return `<section class="q-card q-stack q-chart">
      <div class="q-line q-ops-between"><strong>${i(direction, 16)} ${title}</strong><span class="q-muted">${summary[1]} avg</span></div>
      <div class="q-bars q-bars-${tone}" role="img" aria-label="${title} sample history, minimum ${summary[0]}, average ${summary[1]}, maximum ${summary[2]}">
        ${values.map((height) => `<span style="height:${height}%" aria-hidden="true"></span>`).join('')}
      </div>
      <div class="q-line q-ops-between q-muted"><span>Min ${summary[0]}</span><span>Max ${summary[2]}</span></div>
    </section>`
  }

  function monitoringCharts(period) {
    const sample = periods[period]
    return `${chart('Download speed', sample.download, 'purple', sample.downloadStats, 'arrow-down')}
      ${chart('Upload speed', sample.upload, 'blue', sample.uploadStats, 'arrow-up')}`
  }

  screen({
    id: 'monitoring',
    title: 'Monitoring',
    group: groups.operations,
    note: 'Les débits en cours restent visibles avant les graphiques et la période s’applique à tout l’historique.',
    render: () => `${page('Monitoring', '', btn('Refresh', { icon: 'refresh' }))}
      <div class="q-stack q-monitor-overview">
        <div class="q-card q-stack">
          <div class="q-line q-ops-between">${pill('Connected', 'good')}<span class="q-muted">Sampled 10:42:15</span></div>
          <div class="q-grid">
            <div class="q-stack"><span class="q-muted">${i('arrow-down', 14)} Download</span><strong class="q-title">38.2 MB/s</strong></div>
            <div class="q-stack"><span class="q-muted">${i('arrow-up', 14)} Upload</span><strong class="q-title">6.4 MB/s</strong></div>
          </div>
        </div>
        <div class="q-grid q-monitor-metrics">
          <div class="q-card q-stack"><span class="q-muted">Torrents</span><strong class="q-title">2,148</strong><span class="q-muted">312 active · 3 with errors</span>${nav('torrents', 'View torrents', { icon: 'arrow-right' })}</div>
          <div class="q-card q-stack"><span class="q-muted">Unassociated</span><strong class="q-title">284 GB</strong><span class="q-muted">37 files</span>${nav('files', 'View files', { icon: 'arrow-right' })}</div>
        </div>
      </div>
      ${sub('History', '<span class="q-muted" data-ops-window>Last 7 days · UTC</span>')}
      <fieldset class="q-segment q-ops-periods" aria-label="History period">
        ${Object.entries(periods).map(([id, { label }]) => `<label><input type="radio" name="qwb-ops-period" value="${id}" ${id === 'hour' ? 'checked' : ''}><span>${label}</span></label>`).join('')}
      </fieldset>
      <div class="q-stack q-monitor-charts" data-ops-charts>${monitoringCharts('hour')}</div>
      <div class="q-stack q-monitor-panels">
        <details class="q-disclosure"><summary>Traffic and torrent activity</summary>
          <div class="q-stack">
            ${chart('Transfer volume', [33, 58, 12, 72, 31, 48, 23, 55], 'purple', ['12 GB', '86 GB', '212 GB'], 'transfer')}
            ${chart('Active torrents', [30, 33, 26, 51, 62, 58, 53, 70], 'blue', ['204', '278', '319'], 'activity')}
            ${row({ title: 'Torrent errors', subtitle: 'Most recent sample', trailing: pill('3 errors', 'bad') })}
          </div>
        </details>
        <section class="q-stack">
          ${sub('Storage usage')}
          <div class="q-card q-stack">
            <div class="q-line q-ops-between"><strong>Movies</strong><span class="q-muted">2.2 TB available</span></div>${progress(78)}
            <div class="q-line q-ops-between"><strong>TV Shows</strong><span class="q-muted">3.6 TB available</span></div>${progress(64)}
          </div>
        </section>
      </div>
      <details class="q-disclosure"><summary>View history data</summary>
        ${row({ title: '10:00–11:00 UTC', subtitle: 'Download 28.4 MB/s · Upload 4.8 MB/s', trailing: pill('312 active') })}
        ${row({ title: '09:00–10:00 UTC', subtitle: 'Download 24.7 MB/s · Upload 4.2 MB/s', trailing: pill('292 active') })}
      </details>`,
  })

  const jobs = [
    { title: 'Harbor Lights S02E03 1080p WEB-DL', source: 'Library', status: 'Stopped', tone: 'warn', time: '10:26', path: '/tvshows/Harbor.Lights.2024', message: 'Added to qBittorrent and left stopped.' },
    { title: 'The Glass Coast 2025 2160p BluRay REMUX', source: 'Library', status: 'Needs review', tone: 'warn', time: '09:58', path: '/movies/The.Glass.Coast.2025', message: 'The final verification did not complete.', action: 'Retry verification' },
    { title: 'Signal Room S01 1080p WEB-DL', source: 'Manual upload', status: 'Added', tone: 'good', time: '09:17', path: '/downloads', message: 'Torrent added to qBittorrent.' },
    { title: 'Northbound 2024 1080p BluRay', source: 'Library', status: 'Pending', tone: 'blue', time: '08:49', path: '/movies/Northbound.2024', message: 'Waiting for qBittorrent to finish checking the torrent.', action: 'Check status' },
  ]

  screen({
    id: 'history',
    title: 'Add history',
    group: groups.operations,
    note: 'Le statut et l’heure se lisent sans ouvrir le détail qui contient le chemin et l’action de reprise.',
    render: () => `${page('Add history')}
      ${field('Filter history', { attrs: 'data-ops-history-query' })}
      <div class="q-stack">
        ${jobs.map(({ title, source, status, tone, time, path, message, action }) => `<details class="q-disclosure" data-ops-job="${[title, source, status, path].join(' ').toLowerCase()}">
          <summary><span class="q-stack"><strong>${title}</strong><small class="q-muted">${source} · ${time}</small></span>${pill(status, tone)}</summary>
          <div class="q-stack"><p>${message}</p><div class="q-stack"><span class="q-muted">Save path</span><code>${path}</code></div>${action ? btn(action, { icon: 'refresh', kind: 'primary' }) : ''}</div>
        </details>`).join('')}
        <p class="q-muted" data-ops-history-empty hidden>No matching entries.</p>
      </div>`,
    footer: () => pager('4 entries', '1 / 1'),
  })

  function select(label, options, selected, attrs = '') {
    return `<label class="q-stack q-ops-field"><span>${label}</span><select class="q-select" ${attrs}>${options.map(([value, name]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${name}</option>`).join('')}</select></label>`
  }

  function entry(label, { value = '', type = 'text', attrs = '' } = {}) {
    return `<label class="q-stack q-ops-field"><span>${label}</span><input class="q-field" type="${type}" value="${value}" ${attrs}></label>`
  }

  function toggle(label, checked = false, hint = '') {
    return `<label class="q-line q-ops-between q-ops-toggle"><span><strong>${label}</strong>${hint ? `<small class="q-muted">${hint}</small>` : ''}</span><input type="checkbox"${checked ? ' checked' : ''}></label>`
  }

  function settingsTabs(active) {
    return `<nav class="q-segment" aria-label="Settings">${nav('settings', 'App', { kind: active === 'settings' ? 'primary' : 'ghost' })}${nav('server-settings', 'qBittorrent', { kind: active === 'server-settings' ? 'primary' : 'ghost' })}</nav>`
  }

  screen({
    id: 'settings',
    title: 'App settings',
    group: groups.account,
    note: 'Les préférences d’affichage sont directement accessibles et les intervalles sont regroupés dans un volet.',
    render: () => `${page('Settings', '', nav('torrents', 'Close', { icon: 'x' }))}
      <div class="q-stack q-settings-content">
        ${settingsTabs('settings')}
        ${sub('Appearance')}
        <div class="q-card q-form">${select('Theme', [['system', 'Use system theme'], ['light', 'Light'], ['dark', 'Dark']], 'system')}</div>
        ${sub('Torrent list')}
        <div class="q-card q-stack">${toggle('Group copies', true, 'Group completed torrents with the same name and size.')}
          <details class="q-disclosure"><summary>Visible columns</summary>
            <div class="q-stack q-settings-fields">${['Status', 'Name', 'Tracker', 'Download speed', 'Upload speed', 'Size', 'Ratio', 'ETA', 'Category'].map((column, index) => toggle(column, index < 6)).join('')}</div>
          </details>
        </div>
        <details class="q-disclosure"><summary>Refresh intervals</summary>
          <div class="q-form q-settings-fields">${['Torrent list', 'Properties', 'Pieces', 'Trackers', 'Peers', 'Content'].map((item) => entry(`${item} (ms)`, { value: '1000', type: 'number', attrs: 'min="200" step="100"' })).join('')}</div>
        </details>
      </div>`,
  })

  const serverSections = {
    behavior: { label: 'Behavior', render: () => `<div class="q-card q-form">${select('Language', [['en', 'English']], 'en')}${toggle('Enable log file', true)}${entry('Log file location', { value: '/config/qBittorrent/logs' })}</div>` },
    download: { label: 'Downloads', render: () => `<div class="q-card q-form">${entry('Default save path', { value: '/downloads' })}${select('Torrent content layout', [['original', 'Original'], ['folder', 'Create subfolder'], ['flat', 'Do not create a subfolder']], 'original')}${toggle('Keep incomplete torrents in a separate folder')}${toggle('Add .!qB extension to incomplete files')}</div>` },
    connection: { label: 'Connection', render: () => `<div class="q-card q-form">${entry('Listening port', { type: 'number', value: '6881' })}${toggle('Use UPnP / NAT-PMP', true)}</div>` },
    speed: { label: 'Speed', render: () => `<div class="q-card q-form">${entry('Download limit (KiB/s)', { type: 'number', value: '0' })}${entry('Upload limit (KiB/s)', { type: 'number', value: '0' })}</div>` },
    bittorrent: { label: 'BitTorrent', render: () => `<div class="q-card q-stack">${toggle('Enable DHT', true)}${toggle('Enable Peer Exchange', true)}${toggle('Enable Local Peer Discovery')}</div>` },
    rss: { label: 'RSS', render: () => `<div class="q-card q-stack">${toggle('Enable fetching RSS feeds')}${toggle('Enable auto-downloading RSS torrents')}</div>` },
    webui: { label: 'Web UI', render: () => `<div class="q-card q-form">${entry('Web UI port', { type: 'number', value: '8080' })}${entry('Server domains', { value: 'qbt.example.test' })}</div>` },
    advanced: { label: 'Advanced', render: () => `<div class="q-card q-form">${entry('Network interface', { value: 'Any interface' })}${entry('Disk cache (MiB)', { type: 'number', value: '-1' })}</div>` },
  }

  screen({
    id: 'server-settings',
    title: 'qBittorrent settings',
    group: groups.account,
    note: 'Un sélecteur remplace les huit onglets et le bouton Enregistrer reste accessible au bas de l’écran.',
    render: () => `${page('Settings', '', nav('torrents', 'Close', { icon: 'x' }))}
      <div class="q-stack q-settings-content">
        ${settingsTabs('server-settings')}
        ${select('Section', Object.entries(serverSections).map(([key, { label }]) => [key, label]), 'download', 'data-ops-server-section')}
        <div class="q-stack q-settings-server-fields" data-ops-server-content>${serverSections.download.render()}</div>
      </div>`,
    footer: () => btn('Save settings', { icon: 'device-floppy', kind: 'primary' }),
  })

  function authCard(title, contents) {
    return `<section class="q-hero q-ops-auth"><div class="q-card q-stack">
      <img src="qwb.png" alt="QWB" width="48" height="48">
      ${page(title)}${contents}
    </div></section>`
  }

  screen({
    id: 'login',
    title: 'Sign in',
    group: groups.account,
    shell: 'none',
    note: 'La passkey est l’action principale et la connexion administrateur s’ouvre uniquement à la demande.',
    render: () => authCard('Sign in to QWB', `${nav('torrents', 'Sign in with a passkey', { icon: 'key', kind: 'primary' })}
      <details class="q-disclosure"><summary>Administrator sign-in</summary>
        <div class="q-form">
          ${entry('Username', { attrs: 'autocomplete="username"' })}
          ${entry('Password', { type: 'password', attrs: 'autocomplete="current-password"' })}
          ${nav('torrents', 'Sign in', { kind: 'primary' })}
        </div>
      </details>`),
  })

  screen({
    id: 'enroll',
    title: 'Passkey enrollment',
    group: groups.account,
    shell: 'none',
    note: 'Le lien d’invitation ouvre directement la création de passkey, sur un écran dédié.',
    render: () => authCard('Join QWB', `<p class="q-muted">Use this invitation to create a passkey for your account.</p>
      ${nav('torrents', 'Create your passkey', { icon: 'key', kind: 'primary' })}
      ${nav('login', 'Back to sign in', { icon: 'arrow-left' })}`),
  })

  screen({
    id: 'account',
    title: 'Account',
    group: groups.account,
    note: 'Les actions de session et la création d’invitations administrateur sont dans des blocs distincts.',
    render: () => `${page('Account')}
      <div class="q-card q-stack">
        ${row({ title: 'alex', subtitle: 'Signed in', leading: i('user-circle', 28), trailing: pill('Administrator', 'purple') })}
        ${btn('Add a passkey', { icon: 'key', kind: 'primary' })}
        ${nav('login', 'Sign out', { icon: 'logout' })}
      </div>
      ${sub('Invite a user')}
      <div class="q-card q-form">
        ${entry('Invitee username', { value: 'sam', attrs: 'autocomplete="off" data-ops-invite-user' })}
        <button type="button" class="q-btn primary" data-ops-invite>${i('link', 16)} Create invitation</button>
        <div class="q-stack" data-ops-invite-result hidden>
          <p class="q-muted" role="status">Invitation ready · Expires tomorrow at 10:42</p>
          ${entry('Invitation link', { value: 'https://qwb.example.test/#/enroll?token=sample', attrs: 'readonly' })}
          <div class="q-wrap">${btn('Copy link', { icon: 'copy' })}${nav('enroll', 'Open invitation', { icon: 'arrow-right' })}</div>
        </div>
      </div>`,
  })

  screen({
    id: 'about',
    title: 'About QWB',
    group: groups.account,
    note: 'Les mentions des fournisseurs sont regroupées dans À propos et restent accessibles depuis le menu QWB.',
    render: () => `${page('About QWB')}
      <section class="q-card q-stack" aria-label="Metadata credits">
        ${sub('Metadata credits')}
        <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer">The Movie Database ${i('external-link', 14)}</a>
        <p class="q-muted">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
        <a href="https://www.thetvdb.com/" target="_blank" rel="noreferrer">TV metadata from TheTVDB ${i('external-link', 14)}</a>
        <a href="https://www.justwatch.com/" target="_blank" rel="noreferrer">Streaming and rental availability from JustWatch ${i('external-link', 14)}</a>
      </section>`,
  })

  document.addEventListener('change', ({ target }) => {
    if (target.matches('[name="qwb-ops-period"]')) {
      const { value } = target
      const chartArea = document.querySelector('[data-ops-charts]')
      const windowLabel = document.querySelector('[data-ops-window]')
      if (chartArea && windowLabel && periods[value]) {
        chartArea.innerHTML = monitoringCharts(value)
        windowLabel.textContent = `Last ${periods[value].window} · UTC`
      }
    }
    if (target.matches('[data-ops-server-section]')) {
      const section = serverSections[target.value]
      const content = document.querySelector('[data-ops-server-content]')
      if (section && content) content.innerHTML = section.render()
    }
  })

  document.addEventListener('input', ({ target }) => {
    if (!target.matches('[data-ops-history-query]')) return
    const query = target.value.trim().toLowerCase()
    const entries = Array.from(document.querySelectorAll('[data-ops-job]'))
    for (const entry of entries) entry.hidden = !entry.dataset.opsJob.includes(query)
    const empty = document.querySelector('[data-ops-history-empty]')
    if (empty) empty.hidden = entries.some((entry) => !entry.hidden)
  })

  document.addEventListener('click', ({ target }) => {
    if (!target.closest('[data-ops-invite]')) return
    const form = target.closest('.q-form')
    const input = form?.querySelector('[data-ops-invite-user]')
    const result = form?.querySelector('[data-ops-invite-result]')
    if (!input?.value.trim()) {
      input?.focus()
      return
    }
    if (result) result.hidden = false
  })
})()
