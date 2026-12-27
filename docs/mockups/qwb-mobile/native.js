(() => {
  'use strict';

  const {esc, i, nav, page, pill, row, screens} = window.QWB;
  const screenIds = new Set(screens.map((screen) => screen.id));
  const v1Ids = new Set([...screenIds].filter((id) => !['library-home','to-acquire','episode','activity'].includes(id)));
  const destinations = [ ['library-home','Library','books'], ['torrents','Torrents','transfer'], ['activity','Activity','activity'] ];
  const operations = new Set(['activity','monitoring','history','refresh']);
  const sheets = new Set(['filters','add-torrent','torrent-actions','relocate']);
  const longTasks = new Set(['global','find','alternatives','batch-rename','mediainfo','match']);
  const sessionViews = new Set(['login','enroll']);
  const currentTransfer = {title:'Harbor Lights · S02E03', status:'Downloading', percent:68, route:'torrent?item=0'};
  const phoneDestinations = [...destinations, ['global','Search','search']];
  const searchContexts = {
    'northern-current': {title:'Northern Current · S02E12 · Still Water', release:'Northern Current S02E12 Still Water', season:'2', episode:'12'},
    'night-ferry': {title:'Night Ferry · 2026', release:'Night Ferry 2026', movie:true},
  };
  let background = '';
  let sheetCaller;
  let searchCaller = 'library-home';
  let acquisitionTarget;
  let lastAdded;
  let activeShell;
  let dockScrollBody;
  let manuallyExpandedAt;
  let dockScrollTop = 0;
  let dockTravel = 0;
  let globalQuery = '';
  let globalScope = 'all';

  function groups(base) {
    const [transfers, library, paths, account] = base;
    return [
      [library[0], ['library-home','to-acquire',...library[1].flatMap((id) => id === 'tv-detail' ? [id,'episode'] : [id])]],
      [transfers[0], [...transfers[1],'activity']],
      paths,
      account,
    ];
  }

  function destinationFor(id) {
    if (id === 'global') return 'global';
    if (operations.has(id)) return 'activity';
    return id.startsWith('torrent') || id === 'add-torrent' ? 'torrents' : 'library-home';
  }

  function tabs(id, className, items = destinations) {
    const active = destinationFor(id);
    return `<nav class="${className}" aria-label="QWB sections">${items.map(([href,label,icon]) =>
      `<a href="#${href}"${href === active ? ' aria-current="page"' : ''}>${i(icon,21)}<span>${label}</span></a>`).join('')}</nav>`;
  }

  function logo() { return `<img src="qwb.png" alt=""><span>QWB</span>${i('chevron-down',12)}`; }
  function navigationMenu() {
    return `<details class="n-menu"><summary class="n-logo" aria-label="QWB menu">${logo()}</summary>
      <nav class="n-menu-panel" aria-label="All QWB views">
        ${menuSection('Media library',[
          ['library-home','Library','books'], ['to-acquire','To acquire','download'], ['tv','TV Shows','device-tv'], ['movies','Movies','movie'],
          ['files','Files','folders'], ['calendar','Calendar','calendar'], ['discover','Discover','compass'], ['watchlist','Watchlist','bookmark'], ['youtube','YouTube','brand-youtube'],
        ])}
        ${menuSection('qBittorrent',[
          ['torrents','Torrents','transfer'], ['activity','Activity','activity'], ['monitoring','Monitoring','activity'], ['history','Add history','history'],
        ])}
        ${menuSection('QWB',[
          ['settings','App settings','settings'], ['account','Account','user-circle'], ['about','About','info-circle'],
        ])}
      </nav>
    </details>`;
  }

  function menuSection(title, items) {
    return `<div><h2>${title}</h2>${items.map(([id,label,icon]) => `<a href="#${id}">${i(icon,17)} ${label}</a>`).join('')}</div>`;
  }

  function renderToolbar(shell, screen, profile) {
    const {id} = screen;
    if (shell.hidden) return;
    const contextAction = screen.top === 'settings' ? nav('settings','Settings',{icon:'settings',className:'icon-only n-tool'})
      : screen.top === 'refresh' ? nav('refresh','Library refresh',{icon:'refresh', className:'icon-only n-tool'}) : '';
    if (profile === 'iphone') {
      const tools = window.QWB.nativeShowTools?.toolbar(screen);
      shell.innerHTML = tools || `<div class="n-toolbar-leading"><a class="n-logo" href="#navigation" aria-label="QWB menu">${logo()}</a><span class="n-phone-current">${esc(screen.title)}</span></div>${contextAction}`;
      return;
    }
    shell.innerHTML = `<div class="n-toolbar-leading">${navigationMenu()}
      ${profile === 'mac' ? `<span class="n-toolbar-title">${esc(screen.title)}</span>` : ''}</div>
      ${profile === 'ipad' ? tabs(id,'n-ipad-tabs') : ''}
      <a class="n-search" href="#global">${i('search',17)}<span>Search QWB</span>${profile === 'mac' ? '<kbd>⌘ K</kbd>' : ''}</a>${contextAction}`;
  }

  function transferControl(className = '') {
    const {title,status,percent,route} = currentTransfer;
    return `<a class="n-live-strip ${className}" href="#${route}" aria-label="Current transfer, ${esc(title)}, ${status} at ${percent} percent">
      <span class="n-live-icon" aria-hidden="true"></span><span class="n-live-copy"><strong>${esc(title)}</strong>
      <span>${status} · ${percent}%</span></span><span class="n-live-progress" aria-hidden="true"><i style="width:${percent}%"></i></span>${i('chevron-right',15)}</a>`;
  }

  function setDockMode(dock, compact) {
    dock.dataset.compact = String(compact);
    dock.closest('#device').dataset.dockCompact = String(compact);
    dockScrollTop = dockScrollBody?.scrollTop ?? 0;
    dockTravel = 0;
  }

  function onDockScroll() {
    const dock = document.querySelector('#native-navigation');
    if (dock.hidden || dock.dataset.screen === 'global' || !dockScrollBody) return;
    const scrolled = dockScrollBody.scrollTop;
    const delta = scrolled - dockScrollTop;
    dockScrollTop = scrolled;
    if (delta !== 0) dockTravel = Math.sign(delta) === Math.sign(dockTravel) ? dockTravel + delta : delta;
    if (manuallyExpandedAt !== undefined) {
      if (Math.abs(scrolled - manuallyExpandedAt) < 32 && scrolled > 24) return;
      manuallyExpandedAt = undefined;
    }
    if (scrolled >= 88 && dockTravel >= 24 && dock.dataset.compact !== 'true') setDockMode(dock, true);
    else if ((scrolled <= 24 || dockTravel <= -32) && dock.dataset.compact === 'true') setDockMode(dock, false);
  }

  function showDock(screen, profile, view, body, footer) {
    const dock = document.querySelector('#native-navigation');
    if (dockScrollBody !== body) {
      dockScrollBody?.removeEventListener('scroll', onDockScroll);
      dockScrollBody = body;
      body.addEventListener('scroll', onDockScroll, {passive:true});
    }
    const search = screen.id === 'global';
    dock.hidden = profile !== 'iphone' || (!search && (screen.shell === 'none' || sheets.has(screen.id) || longTasks.has(screen.id)));
    view.dataset.mobileDock = String(!dock.hidden);
    view.dataset.dockStatus = String(!search);
    view.dataset.dockFooter = String(!footer.hidden);
    dock.dataset.screen = screen.id;
    if (dock.hidden) return;
    const [,section,icon] = phoneDestinations.find(([id]) => id === destinationFor(screen.id));
    dock.innerHTML = `<div class="n-dock-expanded">${search ? '' : transferControl()}${tabs(screen.id,'n-phone-tabs',phoneDestinations)}</div>
      ${search ? '' : `<div class="n-dock-compact" role="group" aria-label="Compact navigation">
        <button type="button" class="n-dock-button" data-native-expand aria-expanded="false" aria-label="Show all sections, current section ${esc(section)}">${i(icon,21)}</button>
        ${transferControl('compact')}<a class="n-dock-button" href="#global" aria-label="Search QWB">${i('search',21)}</a></div>`}`;
    manuallyExpandedAt = undefined;
    setDockMode(dock, false);
    if (!search && new URLSearchParams(location.hash.split('?')[1]).get('dock') === 'compact') {
      body.scrollTop = Math.min(120, body.scrollHeight - body.clientHeight);
    }
    onDockScroll();
  }

  function beforeChange({from,to,body,shell,footer}) {
    if (to.id === 'global') searchCaller = from.id;
    if (!sheets.has(to.id) || sheets.has(from.id)) return;
    sheetCaller = from.id;
    const original = body.querySelector('.screen-content');
    if (!original) return;
    const html = document.createElement('div');
    for (const element of [shell,body,footer]) {
      if (element.hidden) continue;
      const copy = element.cloneNode(true);
      copy.removeAttribute('id');
      copy.querySelectorAll('[id]').forEach((item) => item.removeAttribute('id'));
      html.append(copy);
    }
    background = html.innerHTML;
  }

  function setLayer(view, screen, body) {
    const context = document.querySelector('#native-context');
    const sheet = sheets.has(screen.id);
    view.dataset.layer = sheet ? 'sheet' : longTasks.has(screen.id) ? 'task' : 'page';
    context.hidden = !sheet;
    if (!sheet) return;
    context.innerHTML = background || `<div class="q-body"><div class="q-stack">${page('Library')}
      <div class="q-list">${row({title:'Harbor Lights', subtitle:'S02E03 · Signal Fire', leading:i('device-tv'),meta:pill('To acquire','warn')})}
      ${row({title:'Night Ferry',subtitle:'Movie · Digital release',leading:i('movie')})}</div></div></div>`;
    const back = body.querySelector('.q-sheet-heading a');
    if (back && sheetCaller && sheetCaller !== screen.id) {
      const returnScope = sheetCaller === 'find' && acquisitionTarget ? `?${new URLSearchParams(acquisitionTarget)}` : '';
      back.setAttribute('href', `#${sheetCaller}${returnScope}`);
    }
  }

  function linkToV1(screen) {
    const comparison = document.querySelector('#compare-v1');
    const hash = new URLSearchParams(location.hash.split('?')[1]);
    const id = v1Ids.has(screen.id) ? screen.id : ({'library-home':'tv','to-acquire':'calendar','episode':'tv-detail','activity':'monitoring'})[screen.id];
    if (screen.id === 'episode') hash.set('episode','S02E03');
    comparison.href = `index.html#${id}?${hash}`;
  }

  function applyGlobalFilter(body) {
    const items = [...body.querySelectorAll('[data-global-result]')];
    if (!items.length) return;
    const query = globalQuery.trim().toLowerCase();
    for (const item of items) {
      const kind = item.querySelector('h2')?.textContent === 'Torrents' ? 'torrents' : 'media';
      item.hidden = !item.dataset.globalResult.includes(query) || (globalScope !== 'all' && globalScope !== kind);
    }
    body.querySelector('[data-global-empty]').hidden = items.some((item) => !item.hidden);
    body.querySelectorAll('[data-native-search-scope]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.nativeSearchScope === globalScope));
    });
  }

  function patchGlobal(body) {
    if (!body.querySelector('[data-global-query]')) return;
    const top = body.querySelector('.screen-content h1');
    top.classList.remove('sr-only');
    top.classList.add('n-large-title');
    top.textContent = 'Search';
    const first = body.querySelector('[data-global-query]').closest('.q-line');
    const searchBack = first.querySelector('a');
    searchBack.href = `#${searchCaller}`;
    first.classList.add('n-global-entry');
    body.querySelector('[data-global-query]').value = globalQuery;
    if (!body.querySelector('[data-native-search-scope]')) {
      first.insertAdjacentHTML('afterend', `<div class="q-segment n-search-scope" role="group" aria-label="Search scope">
        ${[['all','All'],['media','Media'],['torrents','Torrents']].map(([value,label])=>`<button type="button" data-native-search-scope="${value}" aria-pressed="false">${label}</button>`).join('')}
      </div>`);
    }
    body.querySelectorAll('[data-global-result] a[href*="episode=S02E03"]').forEach((item) => { item.href='#episode'; });
    applyGlobalFilter(body);
  }

  function patchAcquisition(screen, body, footer) {
    if (screen.id === 'filters' && acquisitionTarget) {
      const button = footer.querySelector('a[href^="#find"]');
      if (button) button.href = `#find?${new URLSearchParams(acquisitionTarget)}`;
    }
    if (screen.id !== 'find' && screen.id !== 'alternatives') return;
    const params = new URLSearchParams(location.hash.split('?')[1]);
    const from = params.get('from');
    const target = params.get('target');
    const context = Object.hasOwn(searchContexts,target) ? searchContexts[target] : undefined;
    if (screenIds.has(from)) {
      acquisitionTarget = target ? {from,target} : {from};
      const back = body.querySelector('.q-sheet-heading a');
      back.href = `#${from}`;
      back.setAttribute('aria-label','Back to previous view');
      const description = body.querySelector('.q-sheet-heading p');
      description.textContent = context?.title || (from === 'episode' ? 'Harbor Lights · S02E03 · Signal Fire' : description.textContent);
    } else acquisitionTarget = undefined;
    const advanced = body.querySelector('.q-find-toolbar .q-grid');
    if (advanced && !advanced.querySelector('[data-native-imdb]')) {
      advanced.insertAdjacentHTML('beforeend','<label>IMDb ID<input data-native-imdb class="q-field" placeholder="Optional"></label>');
    }
    if (context) {
      const labels = [...(advanced?.children ?? [])];
      for (const [index, label] of labels.entries()) {
        if (context.movie && [0,2,3].includes(index)) label.hidden = true;
        if (!context.movie && index === 2) label.querySelector('input').value = context.season;
        if (!context.movie && index === 3) label.querySelector('input').value = context.episode;
      }
      body.querySelectorAll('[data-release] h3').forEach((heading) => {
        heading.textContent = heading.textContent.replace(/^Harbor Lights S02E03(?: Signal Fire)?/,context.release);
      });
    }
  }

  function patchTorrentTable(body, profile, view) {
    const table = body.querySelector('[data-torrent-list]');
    if (!table) return;
    const heading = table.querySelector('.q-torrent-heading');
    const toolbar = body.querySelector('.q-sortbar');
    toolbar.querySelector('[data-action="toggle-inspector"]')?.remove();
    if (profile === 'mac' || (profile === 'ipad' && view.dataset.orientation === 'landscape')) {
      toolbar.insertAdjacentHTML('beforeend', `<button type="button" class="q-btn" data-action="toggle-inspector" aria-pressed="${!body.querySelector('.q-inspector').hidden}">${i('layout-sidebar-right',16)} Inspector</button>`);
    }
    if (profile === 'iphone') {
      heading.setAttribute('aria-hidden','true');
      table.removeAttribute('role');
      table.querySelectorAll('[role="row"],[role="cell"],[role="columnheader"]').forEach((item)=>item.removeAttribute('role'));
      return;
    }
    heading.firstElementChild.setAttribute('role','columnheader');
    heading.querySelectorAll('[data-torrent-column]').forEach((header) => {
      const {torrentColumn} = header.dataset;
      header.setAttribute('role','columnheader');
      header.setAttribute('aria-sort', table.dataset.sortColumn === torrentColumn
        ? (Number(table.dataset.sortDirection) === 1 ? 'ascending' : 'descending') : 'none');
      if (!header.firstElementChild) {
        header.innerHTML = `<button type="button" data-native-sort="${torrentColumn}">${esc(header.textContent)}</button>`;
      }
    });
    heading.removeAttribute('aria-hidden');
    table.setAttribute('role','table');
    table.setAttribute('aria-label','Torrents');
    heading.setAttribute('role','row');
    table.querySelectorAll('.q-torrent-row').forEach((row) => {
      row.setAttribute('role','row');
      row.querySelectorAll(':scope > [data-torrent-column], :scope > .q-row-lead').forEach((cell) => cell.setAttribute('role','cell'));
    });
  }

  function applyTableSort(button) {
    const column = button.dataset.nativeSort;
    const table = button.closest('[data-torrent-list]');
    const order = table.dataset.sortColumn === column && Number(table.dataset.sortDirection) === 1 ? -1 : 1;
    window.QWB.sortTorrents(table, column, order);
    const choice = document.querySelector('[data-sort-choice]');
    if (choice) {
      choice.value = `${column}:${order}`;
      if (choice.selectedIndex < 0) choice.value = '';
    }
  }

  function showAdded() {
    const row = document.querySelector('[data-native-added]');
    if (!row || !lastAdded) return;
    row.querySelector('[data-native-added-title]').textContent = lastAdded;
    row.hidden = false;
  }

  function present({screen, view, shell, body, footer, profile}) {
    activeShell = shell;
    setLayer(view, screen, body);
    renderToolbar(shell, screen, profile);
    window.QWB.nativeShowTools?.attach(profile === 'iphone' ? screen : {id:''}, body);
    if (screen.id === 'global') patchGlobal(body);
    if (profile === 'iphone') {
      const notes = {
        'library-home':'Le dock réunit Library, Torrents, Activity et Search. Au défilement, il garde la section active, le transfert et la loupe.',
        'tv-detail':'Filtre, tri et actions restent ancrés à la fiche. Le dock réduit garde la recherche globale à droite et le transfert au centre.',
        'global':'Search interroge toute la bibliothèque et les torrents. Les scopes gardent la requête saisie et le résultat ouvre l’élément exact.',
      };
      if (notes[screen.id]) document.querySelector('#note').textContent = notes[screen.id];
    }
    if (screen.id === 'tv-detail') {
      const episodeTitle = body.querySelector('.episode-s02e03 .q-row-title:not(a)');
      if (episodeTitle) episodeTitle.outerHTML = `<a class="q-row-title q-row-link" href="#episode">${esc(episodeTitle.textContent)}</a>`;
    }
    if (screen.id === 'calendar') {
      body.querySelectorAll('.q-row').forEach((item) => {
        if (item.textContent.includes('S02E03 · Signal Fire')) item.querySelector('a.q-row-title')?.setAttribute('href','#episode');
      });
    }
    patchAcquisition(screen, body, footer);
    patchTorrentTable(body, profile, view);
    showAdded();
    linkToV1(screen);
    const title = body.querySelector('.n-large-title');
    if (screen.id === 'global' && title) title.textContent = 'Search';
    showDock(screen, profile, view, body, footer);
  }

  function key(event, screen) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (screen.id === 'global') document.querySelector('[data-global-query]')?.focus();
      else {
        location.hash = 'global';
        requestAnimationFrame(() => document.querySelector('[data-global-query]')?.focus());
      }
      return true;
    }
    if (event.key !== 'Escape') return false;
    if (window.QWB.nativeShowTools?.dismiss()) return true;
    const menu = activeShell?.querySelector('.n-menu[open]');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary')?.focus();
      return true;
    }
    if (sessionViews.has(screen.id)) return true;
    if (sheets.has(screen.id) || screen.shell === 'none') {
      const back = document.querySelector('#body .q-sheet-heading a[href^="#"],#body .n-global-entry a[href^="#"]');
      if (back) location.hash = back.hash;
      else if (screen.id === 'navigation') history.back();
      else location.hash = destinationFor(screen.id);
      return true;
    }
    return false;
  }

  document.addEventListener('click', ({target}) => {
    if (target.closest('[data-native-expand]')) {
      const dock = document.querySelector('#native-navigation');
      manuallyExpandedAt = dockScrollBody.scrollTop;
      setDockMode(dock, false);
      dock.querySelector('.n-phone-tabs a[aria-current]')?.focus();
    }
    const searchScope = target.closest('[data-native-search-scope]');
    if (searchScope) {
      globalScope = searchScope.dataset.nativeSearchScope;
      applyGlobalFilter(document.querySelector('#body'));
    }
    const sortButton = target.closest('[data-native-sort]');
    if (sortButton) applyTableSort(sortButton);
    const menu = activeShell?.querySelector('.n-menu[open]');
    if (menu && !menu.contains(target)) menu.open = false;
  });
  document.addEventListener('input', ({target}) => {
    if (!target.matches?.('[data-global-query]')) return;
    globalQuery = target.value;
    applyGlobalFilter(document.querySelector('#body'));
  });

  window.QWB.variant = {start:'library-home',label:'QWB V2.3',groups,beforeChange,present,key,onAdded(title) {
    lastAdded = title || 'Harbor Lights S02E03 Signal Fire';
    showAdded();
  }};
})();
