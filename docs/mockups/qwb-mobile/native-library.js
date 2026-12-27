(() => {
  'use strict';

  const {screen, esc, i, nav, pill, row, poster, page, sub, progress} = window.QWB;
  const group = 'Bibliothèque';

  const signalFire = {
    title: 'Signal Fire', show: 'Harbor Lights', code: 'S02E03', date: 'Jan 14, 2027', poster: 0,
    detail: 'episode', find: 'find?from=episode',
  };

  const sections = [
    {id: 'tv', title: 'TV Shows', count: '268 series', icon: 'device-tv', tone: 'purple'},
    {id: 'movies', title: 'Movies', count: '1,286 titles', icon: 'movie', tone: 'blue'},
    {id: 'youtube', title: 'YouTube', count: '18 sources', icon: 'brand-youtube', tone: 'purple'},
    {id: 'files', title: 'Files', count: '3,664 folders', icon: 'folders', tone: 'blue'},
  ];

  function sourceLink({id, title, count, icon, tone}) {
    return `<a class="n-library-link q-card" href="#${id}">
      <span class="n-source-icon ${tone}">${i(icon, 22)}</span>
      <span class="n-source-copy"><strong>${esc(title)}</strong><small class="q-muted">${esc(count)}</small></span>
      ${i('chevron-right', 14)}
    </a>`;
  }

  function groupedRows(...rows) {
    return `<div class="q-list n-group-list">${rows.join('')}</div>`;
  }

  function releaseRow({title, subtitle, image, detail, find, status, tone}) {
    return row({
      title, subtitle, href: detail, leading: poster(image), meta: pill(status, tone), className: 'n-source-row',
      trailing: nav(find, 'Find', {icon: 'search', className: 'n-quick-action', attrs: `aria-label="Find torrents for ${esc(title)}"`}),
    });
  }

  screen({
    id: 'library-home', title: 'Library', group, top: 'refresh',
    related: ['to-acquire', 'episode', 'tv', 'movies', 'youtube', 'files'],
    note: 'Les contenus à récupérer ouvrent le parcours, avec les quatre collections et les épisodes récents à portée de main.',
    render: () => `<div class="q-stack n-library-home">
      <header class="n-library-title"><h1>Library</h1></header>
      <section class="n-hero-feature q-card" aria-labelledby="n-to-acquire-title">
        <div class="q-stack n-feature-copy">
          ${pill('1 missing · 1 in progress', 'warn')}
          <h2 id="n-to-acquire-title">To acquire</h2>
          <p>${esc(signalFire.show)} · ${esc(signalFire.code)}<br>${esc(signalFire.title)}</p>
          ${nav('to-acquire', 'Review releases', {icon: 'arrow-right', kind: 'primary'})}
        </div>
        ${poster(signalFire.poster, 'n-feature-art')}
      </section>
      <section class="q-stack n-library-sources" aria-label="Collections">
        ${sub('Collections')}
        <div class="q-grid n-library-grid">${sections.map(sourceLink).join('')}</div>
      </section>
      <section class="q-stack n-recent-episodes" aria-label="Recent episodes">
        ${sub('Recent episodes', nav('calendar', 'Calendar', {icon: 'calendar'}))}
        ${groupedRows(
          row({title: signalFire.title, subtitle: `${signalFire.show} · ${signalFire.code} · Today`, href: signalFire.detail,
            leading: poster(signalFire.poster), meta: pill('Missing local file', 'warn'), trailing: i('chevron-right', 16), className: 'n-source-row'}),
          row({title: 'Winter Above the Tree Line', subtitle: 'Field Notes · YouTube · Jan 12', href: 'youtube-detail',
            leading: poster(2), meta: '<span class="q-muted">Downloading · 64%</span>', trailing: i('chevron-right', 16), className: 'n-source-row'}),
        )}
      </section>
    </div>`,
  });

  screen({
    id: 'to-acquire', title: 'To acquire', group, top: 'refresh',
    related: ['library-home', 'episode', 'find', 'calendar', 'watchlist'],
    note: 'Les statuts et les dates séparent la recherche d’un fichier, le téléchargement en cours et la prochaine sortie.',
    render: () => `<div class="q-stack n-acquire">
      ${nav('library-home', 'Library', {icon: 'arrow-left', className: 'q-back'})}
      ${page('To acquire', '1 missing · 1 in progress · 1 upcoming')}
      <section class="q-stack n-acquire-group" aria-label="Missing files">
        ${sub('Missing files')}
        ${groupedRows(releaseRow({title: 'Still Water', subtitle: 'Northern Current · S02E12 · Jan 12', image: 1,
          find: 'find?from=to-acquire&target=northern-current', status: 'Not queued', tone: 'warn'}))}
      </section>
      <section class="q-stack n-acquire-group" aria-label="In progress">
        ${sub('In progress')}
        ${groupedRows(releaseRow({title: signalFire.title, subtitle: `${signalFire.show} · ${signalFire.code} · Today`, image: signalFire.poster,
          detail: signalFire.detail, find: signalFire.find, status: 'Downloading · 68%', tone: 'purple'}))}
      </section>
      <section class="q-stack n-acquire-group" aria-label="Upcoming releases">
        ${sub('Upcoming releases', nav('watchlist', 'Watchlist', {icon: 'bookmark'}))}
        ${groupedRows(releaseRow({title: 'Night Ferry', subtitle: 'Movie watchlist · Digital release · Jan 15', image: 5,
          detail: 'watchlist', find: 'find?from=to-acquire&target=night-ferry', status: 'Tomorrow', tone: 'blue'}))}
      </section>
      ${nav('calendar', 'Open calendar', {icon: 'calendar'})}
    </div>`,
  });

  screen({
    id: 'episode', title: 'Episode · Signal Fire', group, top: 'refresh',
    related: ['tv-detail', 'to-acquire', 'find', 'calendar'],
    note: 'Le résultat ouvre l’épisode précis, avec sa disponibilité, son torrent et une recherche qui conserve le contexte.',
    render: () => `<div class="q-stack n-episode">
      ${nav('tv-detail?episode=S02E03', signalFire.show, {icon: 'arrow-left', className: 'q-back'})}
      <div class="q-stack n-episode-layout">
        <header class="q-card n-episode-hero">
          ${poster(signalFire.poster, 'n-episode-art')}
          <div class="q-stack n-episode-copy">
            <p class="q-muted">${esc(signalFire.show)} · ${esc(signalFire.code)}</p>
            <h1>${esc(signalFire.title)}</h1>
            <time class="q-muted" datetime="2027-01-14">${esc(signalFire.date)}</time>
            ${pill('Missing local file', 'warn')}
            <div class="q-wrap n-episode-actions">
              ${nav(signalFire.find, 'Find torrents', {icon: 'search', kind: 'primary'})}
              <details class="q-disclosure n-episode-more">
                <summary aria-label="Episode actions">${i('dots', 19)}</summary>
                <div class="q-stack">
                  ${nav('tv-detail?episode=S02E03', 'View season', {icon: 'device-tv'})}
                  ${nav('calendar', 'Open calendar', {icon: 'calendar-event'})}
                </div>
              </details>
            </div>
          </div>
        </header>
        <section class="q-stack n-episode-body" aria-label="Availability and torrents">
          ${sub('Availability')}
          ${groupedRows(
            row({title: 'Local file', subtitle: 'No completed file indexed', leading: i('file-video'), trailing: pill('Missing', 'warn'), className: 'n-source-row'}),
            row({title: 'Downloading · 68%', subtitle: 'Aither · 2160p WEB-DL · 9.4 GB', leading: i('download'), href: 'torrent?item=0',
              meta: `<div class="n-episode-progress">${progress(68)}</div>`, trailing: i('chevron-right', 16), className: 'n-source-row'}),
          )}
          ${sub('Season 2')}
          ${groupedRows(row({title: 'The Signal', subtitle: 'S02E02 · Jan 10', leading: i('file-check'), href: 'tv-detail',
            meta: pill('On disk', 'good'), trailing: i('chevron-right', 16), className: 'n-source-row'}))}
        </section>
      </div>
    </div>`,
  });
})();
