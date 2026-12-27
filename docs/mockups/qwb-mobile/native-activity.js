(() => {
  const { screen, i, nav, pill, row, page, sub, progress } = window.QWB;

  function activeDownload() {
    return `<section class="q-stack n-activity-downloads" aria-labelledby="activity-downloads">
      <div class="q-sub"><h2 id="activity-downloads">Active downloads</h2>${nav('torrents?status=Downloading', 'View all', { icon: 'arrow-right', kind: 'subtle' })}</div>
      <a class="q-card q-stack n-activity-transfer" href="#torrent?item=0" aria-labelledby="activity-download-title">
        <div class="q-line q-ops-between n-activity-transfer-state">
          <span class="q-line">${i('download', 17)} ${pill('Downloading', 'purple')}</span>
          ${i('chevron-right', 17)}
        </div>
        <div class="q-stack tight n-activity-transfer-name">
          <h3 id="activity-download-title">Harbor Lights S02E03 · Signal Fire</h3>
          <span class="q-muted">2160p WEB-DL · Aither</span>
        </div>
        <div class="q-stack tight">
          <div class="q-line q-ops-between n-activity-transfer-progress"><strong>68%</strong><span>6.4 of 9.4 GB</span></div>
          ${progress(68)}
        </div>
        <div class="q-line q-ops-between n-activity-transfer-metrics">
          <span class="q-line">${i('arrow-down', 15)} 14.8 MB/s</span>
          <span class="q-muted">3 min 24 s remaining</span>
        </div>
      </a>
    </section>`;
  }

  function recentActivity() {
    return `<section class="q-stack n-activity-events" aria-labelledby="activity-recent">
      <div class="q-sub"><h2 id="activity-recent">Recent activity</h2>${nav('history', 'Add history', { icon: 'history', kind: 'subtle' })}</div>
      <section class="q-stack tight" aria-labelledby="activity-today">
        <h3 id="activity-today" class="q-muted">Today</h3>
        <div class="q-list" aria-live="polite">
          <div class="q-row n-activity-added" data-native-added hidden>
            <div class="q-row-lead">${i('plus', 17)}</div>
            <div class="q-row-main">
              <a class="q-row-title q-row-link" href="#history"><span data-native-added-title>Harbor Lights S02E03 1080p AMZN WEB-DL H.264-NORTH</span></a>
              <span class="q-row-sub">Just now · Added to qBittorrent</span>
            </div>
            <div class="q-row-tail">${pill('Stopped', 'warn')}</div>
          </div>
          ${row({ title: 'The Glass Coast (2025)', subtitle: '15:01 · Download completed', href: 'torrent?item=1', leading: i('check', 17), trailing: pill('Seeding', 'good') })}
          ${row({ title: 'TV show files refreshed', subtitle: '14:42 · Existing library inventory updated', href: 'refresh', leading: i('refresh', 17) })}
        </div>
      </section>
      <section class="q-stack tight" aria-labelledby="activity-yesterday">
        <h3 id="activity-yesterday" class="q-muted">Yesterday</h3>
        <div class="q-list">
          ${row({ title: 'Harbor Lights Season 1', subtitle: '18:23 · qBittorrent reported missing files', href: 'torrent?item=5', leading: i('alert-circle', 17), trailing: pill('Missing files', 'bad') })}
          ${row({ title: 'Northern Current S01E05', subtitle: '17:56 · Added to qBittorrent', href: 'history', leading: i('plus', 17), trailing: pill('Stopped', 'warn') })}
        </div>
      </section>
    </section>`;
  }

  screen({
    id: 'activity',
    title: 'Activity',
    group: 'qBittorrent',
    note: 'Le téléchargement en cours mène directement à sa fiche et l’activité récente regroupe les événements par jour.',
    related: ['torrent', 'torrents', 'history', 'monitoring', 'refresh'],
    render: () => `${page('Activity', '', nav('monitoring', 'Monitoring', { icon: 'activity' }))}
      <div class="n-activity-layout">
        <div class="q-stack n-activity-summary">${activeDownload()}</div>
        ${recentActivity()}
      </div>`,
  });
})();
