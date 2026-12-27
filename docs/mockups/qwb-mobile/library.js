(() => {
  const {screen, i, nav, btn, pill, row, poster, page, sub, tabs, filter, progress, field, pager} = window.QWB;

  const stack = (...items) => `<div class="q-stack">${items.join('')}</div>`;
  const wrap = (...items) => `<div class="q-wrap">${items.join('')}</div>`;
  const tags = (...items) => `<div class="q-tagset">${items.join('')}</div>`;
  const card = (...items) => `<div class="q-card">${items.join('')}</div>`;
  const disclosure = (label, content, open = false) =>
    `<details class="q-disclosure"${open ? ' open' : ''}><summary>${label}</summary>${content}</details>`;
  const toggle = (label, next, icon) => btn(label, {icon, attrs: `data-toggle="${next}" aria-pressed="false"`});
  const selected = (label, value) => `<label class="q-line"><input type="checkbox" aria-label="${label}"${value ? ' checked' : ''}>${label}</label>`;
  const back = (id, label) => nav(id, label, {icon: 'arrow-left', className: 'q-back'});
  const find = (label = 'Find torrents') => nav('find', label, {icon: 'search', kind: 'primary'});
  const match = (label = 'Match title') => nav('match', label, {icon: 'link'});
  const inspect = () => nav('mediainfo', 'MediaInfo', {icon: 'file-info'});
  const libraryMenu = (id, label) => nav(id, label, {icon: 'chevron-right'});

  function choose(name, label, options) {
    return `<section class="q-stack" data-library-choice>
      <fieldset class="q-segment" aria-label="${label}">${options.map(([key, text], at) =>
        `<label><input type="radio" name="${name}" value="${key}" data-library-option${at === 0 ? ' checked' : ''}><span>${text}</span></label>`,
      ).join('')}</fieldset>
      ${options.map(([key, , content], at) => `<div data-library-panel="${key}"${at === 0 ? '' : ' hidden'}>${content}</div>`).join('')}
    </section>`;
  }

  document.addEventListener('change', ({target}) => {
    if (!target.matches?.('input[data-library-option]')) return;
    const section = target.closest('[data-library-choice]');
    for (const panel of section.querySelectorAll('[data-library-panel]')) {
      panel.hidden = panel.dataset.libraryPanel !== target.value;
    }
  });

  function hero({index, title, caption, status, metrics, buttons, menu = ''}) {
    return `<section class="q-card q-stack">
      <div class="q-hero">${poster(index)}<div><h1 class="q-title">${title}</h1><p>${caption}</p>${status}</div></div>
      ${metrics}<div class="q-wrap">${buttons}${menu}</div>
    </section>`;
  }

  function detailLayout(summary, content) {
    return `<section class="q-detail-layout q-stack">
      <aside class="q-detail-summary">${stack(...summary)}</aside>
      <section class="q-detail-main">${stack(...content)}</section>
    </section>`;
  }

  const actions = (label, ...controls) => disclosure(`<span class="q-line">${i('dots')} ${label}</span>`, wrap(...controls));
  const headerActions = (...controls) => `<details class="q-disclosure q-heading-actions"><summary><span class="q-line">${i('dots',16)} Actions</span></summary>${wrap(...controls)}</details>`;

  function releaseCard(index, title, caption, href, status, action = '') {
    return card(
      poster(index),
      `<div class="q-stack">${nav(href, title, {className: 'q-title'})}<span class="q-muted">${caption}</span>${status}${action}</div>`,
    );
  }

  screen({
    id: 'tv', title: 'TV Shows', group: 'Bibliothèque', top: 'refresh',
    note: 'Les filtres affichent les compteurs avant sélection et les lignes mettent en avant les épisodes manquants et la prochaine diffusion.',
    render: () => stack(
      page('TV Shows', '268 series'),
      field('Filter TV shows'),
      wrap(filter('Unmatched', 4), filter('Needs review', 2), filter('Missing', 28), filter('Status', undefined, 'chevron-down')),
      choose('qwb-tv-presentation', 'TV show layout', [['list', 'List', card(
        row({title: 'Harbor Lights', subtitle: '2024 · 18 episodes · 58.2 GB', leading: poster(0), href: 'tv-detail',
          trailing: i('chevron-right'), meta: tags(pill('Running', 'good'), pill('3 missing', 'warn'), pill('Jan 14'))}),
        row({title: 'Northern Current', subtitle: '2022 · 24 episodes · 81.6 GB', leading: poster(1),
          trailing: i('chevron-right'), meta: tags(pill('Running', 'good'), pill('On disk', 'good'))}),
        row({title: 'The Lantern House', subtitle: '2026 · 6 episodes · 14.8 GB', leading: poster(4),
          trailing: match('Review'), meta: tags(pill('Needs review', 'warn'))}),
      )], ['posters', 'Posters', `<div class="q-grid q-poster-grid">${releaseCard(0, 'Harbor Lights', '18 episodes', 'tv-detail', pill('3 missing', 'warn'))}
        ${releaseCard(1, 'Northern Current', '24 episodes', 'calendar', pill('On disk', 'good'))}</div>`]]),
      actions('Select & manage', selected('Harbor Lights'), selected('Northern Current'), btn('Refresh metadata', {icon: 'refresh'}),
        btn('Re-scan & match', {icon: 'folder-search'}), btn('Delete', {icon: 'trash'})),
    ),
    footer: () => pager('268 series', '1 / 12'),
  });

  screen({
    id: 'tv-detail', title: 'TV detail', group: 'Bibliothèque', top: 'refresh',
    note: 'Le bouton de recherche reste dans le header et les fichiers d’un épisode s’ouvrent directement dans sa saison.',
    render: () => stack(
      back('tv', 'TV Shows'),
      detailLayout([
        hero({index: 0, title: 'Harbor Lights', caption: '2024–present',
          status: tags(pill('Running', 'good'), pill('3 missing', 'warn'), pill('ATH', 'blue'), pill('BLU', 'purple')),
          metrics: row({title: '58.2 GB', subtitle: '/tvshows/Harbor.Lights.2024', leading: i('folder')}),
          buttons: find(), menu: headerActions(nav('relocate', 'Set folder', {icon: 'folder-symlink'}), btn('Refresh files', {icon: 'folder-search'}),
            nav('refresh', 'Refresh metadata', {icon: 'refresh'}), inspect(), match('Change TVDB match'), btn('Delete series', {icon: 'trash'}))}),
        `<label class="q-line"><span class="q-muted">TVDB language</span><select class="q-select" aria-label="TVDB language"><option>Original language</option><option>English</option><option>French</option></select></label>`,
      ], [
        field('Filter episodes'),
        sub('Season 2 · 16.8 GB', find('Find pack')),
        `<div class="q-episode-list">${card(
          row({title: 'S02E03 · Signal Fire', subtitle: 'Jan 14 · No local file', leading: i('circle-minus'), trailing: find('Find'), meta: pill('Missing', 'warn'), className: 'episode-s02e03'}),
          disclosure('S02E02 · The Signal', stack(
            row({title: 'Harbor.Lights.S02E02.1080p.mkv', subtitle: 'Jan 10 · 3.6 GB', leading: i('file-video'),
              meta: tags(pill('H265', 'blue'), pill('EN audio'), pill('FR subs'))}),
            wrap(inspect(), btn('2 linked torrents', {icon: 'link'}), btn('Delete file', {icon: 'trash'})),
          ), true),
          row({title: 'S02E01 · High Tide', subtitle: 'Jan 7 · 3.5 GB', leading: i('file-check'), meta: pill('On disk', 'good')}),
        )}</div>`,
        disclosure('Season 1 · 41.4 GB', row({title: '12 episodes', subtitle: '12 on disk', leading: i('file-check')})),
        disclosure('Specials', row({title: 'S00E01 · A Look Back', subtitle: '1.2 GB', trailing: inspect()})),
      ]),
    ),
  });

  screen({
    id: 'movies', title: 'Movies', group: 'Bibliothèque', top: 'refresh',
    note: 'Le titre et le poster gardent la priorité, avec le statut de matching et l’action de revue à portée de pouce.',
    render: () => stack(
      page('Movies', '1,286 movies'), field('Filter movies'),
      wrap(filter('Unmatched', 12), filter('Needs review', 6), filter('Availability', undefined, 'chevron-down')),
      choose('qwb-movie-presentation', 'Movie layout', [['list', 'List', card(
        row({title: 'The Glass Coast', subtitle: '2025 · 38.2 GB', leading: poster(3), href: 'movie-detail',
          trailing: i('chevron-right'), meta: tags(pill('On disk', 'good'), pill('Torrent linked', 'purple'))}),
        row({title: 'The Grey Room', subtitle: '2026 · 18.4 GB', leading: poster(4), trailing: match('Review'), meta: pill('Needs review', 'warn')}),
        row({title: 'Last Crossing', subtitle: '2024 · 24.7 GB', leading: poster(5),
          meta: tags(pill('On disk', 'good'), pill('No torrent', 'warn'))}),
      )], ['posters', 'Posters', `<div class="q-grid q-poster-grid">${releaseCard(3, 'The Glass Coast', '2025 · 38.2 GB', 'movie-detail', pill('In library', 'good'))}
        ${releaseCard(4, 'The Grey Room', '2026 · 18.4 GB', 'match', pill('Needs review', 'warn'))}</div>`]]),
      actions('Select & manage', selected('The Glass Coast'), selected('Last Crossing'), btn('Refresh metadata', {icon: 'refresh'}),
        btn('Re-scan & match', {icon: 'folder-search'}), btn('Delete', {icon: 'trash'})),
    ),
    footer: () => pager('1,286 movies', '1 / 52'),
  });

  screen({
    id: 'movie-detail', title: 'Movie detail', group: 'Bibliothèque', top: 'refresh',
    note: 'Le film reprend la structure de la série et donne accès aux fichiers et aux torrents déjà associés.',
    render: () => stack(
      back('movies', 'Movies'),
      detailLayout([
        hero({index: 3, title: 'The Glass Coast', caption: '2025',
          status: tags(pill('On disk', 'good'), pill('Complete', 'good'), pill('BLU', 'purple')),
          metrics: row({title: '38.2 GB', subtitle: '/movies/The.Glass.Coast.2025', leading: i('folder')}),
          buttons: find(), menu: headerActions(btn('View on TMDB', {icon: 'external-link'}), btn('Refresh movie files', {icon: 'folder-search'}),
            nav('refresh', 'Refresh metadata', {icon: 'refresh'}), match('Change match'), btn('Delete movie', {icon: 'trash'}))}),
      ], [
        sub('Files · 38.2 GB'),
        card(row({title: 'The.Glass.Coast.2025.2160p.mkv', subtitle: '38.2 GB · Jan 11', leading: i('file-video'),
          meta: tags(pill('H265', 'blue'), pill('DV P8', 'purple'), pill('EN audio'), pill('FR subs'))}),
        wrap(inspect(), find('Search file'), btn('Delete file', {icon: 'trash'}))),
        sub('Linked torrents'),
        card(row({title: 'The Glass Coast 2025 2160p REMUX', subtitle: 'Complete · 38.2 GB', leading: pill('BLU', 'purple'),
          trailing: i('chevron-right')})),
      ]),
    ),
  });

  screen({
    id: 'files', title: 'Files', group: 'Bibliothèque', top: 'refresh',
    note: 'L’arborescence se parcourt au toucher et les actions restent accessibles à chaque niveau.',
    render: () => stack(
      page('Files', '3,664 folders'), field('Filter files and folders'),
      wrap(filter('All roots', undefined, 'chevron-down'), filter('File type', undefined, 'chevron-down'), filter('Association', undefined, 'chevron-down')),
      card(
        disclosure(`${i('folder')} Harbor.Lights.2024 ${pill('Mixed', 'warn')}`, stack(
          row({title: '18 files · 58.2 GB', subtitle: 'Modified Jan 10', trailing: find('Search folder')}),
          disclosure(`${i('folder')} Season.02`, stack(
            row({title: 'Harbor.Lights.S02E02.1080p.mkv', subtitle: '3.6 GB · Jan 10', leading: i('file-video'), meta: pill('Linked', 'good')}),
            wrap(inspect(), find('Search file'), btn('Delete', {icon: 'trash'})),
          ), true),
        ), true),
        disclosure(`${i('folder')} Northern.Current.2022 ${pill('Linked', 'good')}`, row({title: '24 files · 81.6 GB',
          subtitle: 'Modified Jan 7', trailing: find('Search folder')})),
        disclosure(`${i('folder')} Last.Crossing.2024 ${pill('Unassociated', 'warn')}`, stack(
          row({title: '1 file · 24.7 GB', subtitle: 'Modified Jan 4', trailing: find('Search folder')}), wrap(btn('Delete folder', {icon: 'trash'})),
        )),
      ),
      actions('Batch actions', selected('Select Harbor Lights'), selected('Select Last Crossing'), inspect(), btn('Delete selected', {icon: 'trash'})),
    ),
    footer: () => pager('3,664 folders', '1 / 147'),
  });

  const calendarDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  function calendarWeek() {
    const releases = {
      14: stack(nav('tv-detail', 'Harbor Lights', {className: 'q-calendar-release'}), '<span class="q-muted">S02E03 · Signal Fire</span>', find('Find')),
      15: stack(nav('watchlist', 'Night Ferry', {className: 'q-calendar-release'}), '<span class="q-muted">Digital release</span>', find('Find')),
    };
    return stack(
      sub('Jan 11 – Jan 17', wrap(btn('Previous', {icon: 'chevron-left'}), btn('Next', {icon: 'chevron-right'}))),
      `<div class="q-calendar-week q-stack" aria-label="Week of January 11">${calendarDays.map((day, index) => {
        const date = 11 + index;
        return `<section class="q-calendar-day q-card" aria-label="${day}, January ${date}"${date === 14 ? ' data-today' : ''}>
          <div class="q-calendar-day-heading q-line"><h3>${day.slice(0, 3)}</h3><time datetime="2027-01-${date}"${date === 14 ? ' aria-current="date"' : ''}>Jan ${date}</time></div>
          ${releases[date] ?? '<p class="q-muted">No releases</p>'}
        </section>`;
      }).join('')}</div>`,
    );
  }

  function calendarAgenda() {
    return `<section class="q-calendar-agenda q-stack" aria-label="Agenda by day">
      ${sub('Thu, Jan 14 · Today')}${card(row({title: 'Harbor Lights', subtitle: 'S02E03 · Signal Fire', leading: poster(0),
        href: 'tv-detail', meta: pill('Missing', 'warn')}), wrap(find()))}
      ${sub('Fri, Jan 15')}${card(row({title: 'Night Ferry', subtitle: 'Movie · Digital release', leading: poster(5),
        href: 'watchlist', meta: pill('To acquire', 'warn')}), wrap(find()))}
      ${sub('Mon, Jan 18')}${card(row({title: 'Northern Current', subtitle: 'S03E01 · Across the Ice', leading: poster(1), meta: pill('Upcoming', 'blue')}))}
    </section>`;
  }

  screen({
    id: 'calendar', title: 'Calendar', group: 'Bibliothèque', top: 'refresh',
    note: 'L’agenda reste groupé par date et la semaine affiche les sept jours côte à côte quand la largeur le permet.',
    render: () => stack(
      page('Calendar', '', toggle('Today', 'Today', 'calendar-event')),
      `<div class="q-calendar-layout q-stack">
        <aside class="q-calendar-controls">${stack(
          wrap(filter('To acquire', undefined, 'chevron-down')),
          disclosure(`${i('calendar')} January 2027`, `<div class="q-form"><label>Go to date<input class="q-select" type="date" value="2027-01-14" aria-label="Go to date"></label></div>`),
          field('Filter calendar'),
        )}</aside>
        <div class="q-calendar-content">${choose('qwb-calendar-view', 'Calendar view', [['agenda', 'Agenda', calendarAgenda()], ['week', 'Week', calendarWeek()]])}</div>
      </div>`,
    ),
  });

  screen({
    id: 'discover', title: 'Discover', group: 'Bibliothèque', top: 'refresh',
    note: 'Les affiches portent une seule action liée à leur état dans la bibliothèque ou la watchlist.',
    render: () => stack(
      page('Discover', '', `<select class="q-select" aria-label="Region"><option>United States</option><option>France</option><option>United Kingdom</option></select>`),
      wrap(filter('Trending'), filter('Streaming'), filter('On TV'), filter('For rent')),
      wrap(filter('All'), filter('Movies'), filter('TV shows')),
      `<div class="q-grid q-poster-grid">${releaseCard(0, 'Harbor Lights', 'Series · 2024', 'tv-detail', pill('In library', 'good'))}
        ${releaseCard(3, 'The Glass Coast', 'Movie · 2025', 'movie-detail', pill('In library', 'good'))}
        ${releaseCard(5, 'Night Ferry', 'Movie · 2026', 'watchlist', pill('Watchlisted', 'purple'))}
        ${releaseCard(4, 'The Grey Room', 'Movie · 2026', 'watchlist', '', toggle('Add to watchlist', 'Watchlisted', 'bookmark'))}</div>`,
    ),
  });

  screen({
    id: 'watchlist', title: 'Watchlist', group: 'Bibliothèque', top: 'refresh',
    note: 'Les dates de sortie et le passage vers la recherche restent visibles sur chaque entrée.',
    render: () => stack(
      page('Watchlist', '', btn('Add title', {icon: 'plus', kind: 'primary'})), field('Filter watchlist'),
      wrap(filter('Availability', undefined, 'chevron-down'), filter('List'), filter('Posters')),
      choose('qwb-watchlist-type', 'Watchlist type', [['movies', 'Movies', card(
        row({title: 'Night Ferry', subtitle: 'Jan 15 · Digital release', leading: poster(5), meta: pill('To acquire', 'warn'), trailing: find('Find')}),
        row({title: 'The Grey Room', subtitle: 'Feb 6 · Theatrical release', leading: poster(4), meta: pill('Upcoming', 'blue'),
          trailing: btn('Remove', {icon: 'bookmark-off'})}),
        row({title: 'The Glass Coast', subtitle: '2025 · 38.2 GB', leading: poster(3), href: 'movie-detail',
          meta: pill('In library', 'good'), trailing: i('chevron-right')}),
      )], ['tv', 'TV shows', card(row({title: 'Harbor Lights', subtitle: 'Next: Jan 14 · S02E03', leading: poster(0), href: 'tv-detail',
        meta: pill('3 missing', 'warn'), trailing: i('chevron-right')}),
      row({title: 'Northern Current', subtitle: 'Next: Jan 18 · S03E01', leading: poster(1), trailing: find('Find')}))]]),
      libraryMenu('calendar', 'Calendar'),
    ),
    footer: () => pager('12 saved titles', '1 / 2'),
  });

  screen({
    id: 'youtube', title: 'YouTube', group: 'Bibliothèque', top: 'refresh',
    note: 'La liste distingue la vérification manuelle et les téléchargements automatiques activés par source.',
    render: () => stack(
      page('YouTube', '18 sources', btn('Add source', {icon: 'plus', kind: 'primary'})), field('Filter YouTube sources'),
      wrap(btn('Refresh YouTube', {icon: 'refresh'}), btn('Import', {icon: 'file-import'})),
      actions('Source tools', btn('Scan folders', {icon: 'folder-search'}), btn('Download settings', {icon: 'settings'})),
      choose('qwb-youtube-presentation', 'YouTube source layout', [['list', 'List', card(
        row({title: 'Field Notes', subtitle: 'Channel · 42 episodes', leading: poster(2), href: 'youtube-detail',
          trailing: i('chevron-right'), meta: tags(pill('Enabled', 'good'), pill('Checked 18m ago'))}),
        row({title: 'Northern Current', subtitle: 'Playlist · 12 episodes', leading: poster(1), meta: tags(pill('Paused', 'warn'), pill('Verified', 'good')),
          trailing: btn('Verify', {icon: 'refresh'})}),
      )], ['posters', 'Posters', `<div class="q-grid q-poster-grid">${releaseCard(2, 'Field Notes', 'Channel · 42 episodes', 'youtube-detail', pill('Enabled', 'good'))}</div>`]]),
    ),
    footer: () => pager('18 sources', '1 / 2'),
  });

  screen({
    id: 'youtube-detail', title: 'YouTube detail', group: 'Bibliothèque', top: 'refresh',
    note: 'Les saisons suivent les années et l’état du téléchargement s’affiche sur l’épisode concerné.',
    render: () => stack(
      back('youtube', 'YouTube'),
      detailLayout([
        hero({index: 2, title: 'Field Notes', caption: 'Channel · 42 episodes',
          status: tags(pill('Enabled', 'good'), pill('Every 6 hours')),
          metrics: row({title: 'Field_Notes', subtitle: 'Verified 18m ago · Folder scanned today', leading: i('folder')}),
          buttons: btn('Verify', {icon: 'refresh'}) + btn('Scan folder', {icon: 'folder-search'})}),
        actions('Actions', btn('Download settings', {icon: 'settings'}), btn('Set local folder', {icon: 'folder'}),
          match('Match TVDB'), toggle('Pause', 'Enable', 'player-pause'), btn('Remove source', {icon: 'trash'})),
      ], [
        field('Filter episodes'), sub('Season 2027', inspect()),
        `<div class="q-episode-list">${card(
          row({title: 'Winter Above the Tree Line', subtitle: 'Jan 12 · 18m 44s', leading: poster(1), meta: tags(pill('Downloading · 64%', 'purple'))}),
          progress(64),
          disclosure('A Trail through the Valley', stack(
            row({title: 'Field.Notes.S2027E20270107000001.mkv', subtitle: 'Jan 7 · 1.8 GB', leading: i('file-video'),
              meta: tags(pill('On disk', 'good'), pill('Archived'), pill('H265', 'blue'))}),
            wrap(inspect(), btn('Re-download', {icon: 'download'}), btn('Delete file', {icon: 'trash'})),
          ), true),
        )}</div>`,
        disclosure('Season 2026 · 40 episodes', wrap(inspect(), btn('Scan season', {icon: 'refresh'}))),
      ]),
    ),
  });

  screen({
    id: 'match', title: 'Match title', group: 'Parcours',
    note: 'Les candidats du fournisseur restent faciles à comparer avant de confirmer l’association.',
    render: () => stack(
      back('movies', 'Movies'), page('Match title', 'The.Grey.Room.2026'),
      wrap(pill('TMDB', 'purple'), pill('Needs review', 'warn')), field('Search TMDB', {value: 'The Grey Room'}),
      sub('Candidates'),
      card(
        row({title: 'The Grey Room', subtitle: '2026 · Feature film', leading: poster(4), trailing: `<input type="radio" name="qwb-match" aria-label="Select The Grey Room, 2026" checked>`}),
        row({title: 'The Gray Room', subtitle: '2019 · Feature film', leading: poster(3), trailing: `<input type="radio" name="qwb-match" aria-label="Select The Gray Room, 2019">`}),
      ),
      btn('View on TMDB', {icon: 'external-link'}),
    ),
    footer: () => wrap(nav('movies', 'Cancel'), nav('movies', 'Confirm match', {icon: 'check', kind: 'primary'})),
  });

  screen({
    id: 'relocate', title: 'Set download folder', group: 'Parcours',
    note: 'Le chemin et les torrents concernés sont visibles avant la validation d’un déplacement.',
    render: () => stack(
      back('tv-detail', 'Harbor Lights'), page('Set download folder', 'Harbor Lights'),
      field('Download folder', {icon: 'folder', value: '/tvshows/Harbor.Lights.2024'}),
      card(selected('Move linked torrents', true)),
      sub('2 torrents to move'),
      card(
        row({title: 'Harbor Lights S01 1080p', subtitle: '41.4 GB · Complete', leading: pill('ATH', 'blue')}),
        `<div class="q-note">/downloads/Harbor.Lights.S01<br>${i('arrow-down', 14)} /tvshows/Harbor.Lights.2024/Season.01</div>`,
        row({title: 'Harbor Lights S02E02 1080p', subtitle: '3.6 GB · Complete', leading: pill('BLU', 'purple')}),
        `<div class="q-note">/downloads/Harbor.Lights.S02E02<br>${i('arrow-down', 14)} /tvshows/Harbor.Lights.2024/Season.02</div>`,
      ),
    ),
    footer: () => wrap(nav('tv-detail', 'Cancel'), toggle('Save & move', 'Moving · 1 of 2', 'folder-symlink')),
  });
})();
