(() => {
  'use strict';

  const {screens, i, nav, esc, sub} = window.QWB;
  const variant = window.QWB.variant;
  const screenById = new Map(screens.map((screen) => [screen.id, screen]));
  const baseGroups = [
    ['qBittorrent', ['torrents','torrent','torrent-trackers','torrent-peers','torrent-content','monitoring','history']],
    ['Bibliothèque', ['files','tv','tv-detail','movies','movie-detail','calendar','discover','watchlist','youtube','youtube-detail']],
    ['Parcours', ['navigation','global','refresh','find','alternatives','filters','mediainfo','torrent-actions','add-torrent','batch-rename','match','relocate']],
    ['Compte et réglages', ['settings','server-settings','account','login','enroll','about']],
  ];
  const groups = variant?.groups(baseGroups) ?? baseGroups;
  const ordered = groups.flatMap(([,ids]) => ids.map((id) => screenById.get(id)));
  const firstScreen = screenById.get(variant?.start) ?? ordered[0];
  const view = document.querySelector('#device');
  const shell = document.querySelector('#shell');
  const body = document.querySelector('#body');
  const footer = document.querySelector('#footer');
  const select = document.querySelector('#scene');
  const studio = document.querySelector('#studio');
  const deck = document.querySelector('#preview-deck');
  const frame = document.querySelector('#preview-frame');
  const studioHeader = document.querySelector('.studio-header');
  const deviceSelect = document.querySelector('#device-profile');
  const rotate = document.querySelector('#rotate');
  const sizeLabel = document.querySelector('#screen-size');
  const previous = document.querySelector('#previous');
  const next = document.querySelector('#next');
  const toast = document.querySelector('#toast');
  const theme = document.querySelector('#theme');
  const documentTitle = document.querySelector('#review-title');
  const reviewNote = document.querySelector('#note');
  const filterValues = new Set();
  const profiles = {
    iphone: {width:402,height:874,label:'iPhone 18 Pro',source:'https://www.apple.com/iphone-18-pro/specs/'},
    ipad: {width:834,height:1112,label:'iPad Pro 10,5 pouces',source:'https://support.apple.com/en-gb/111927'},
    mac: {width:1512,height:982,label:'MacBook Pro 14 pouces',source:'https://support.apple.com/en-us/148300'},
  };
  let active = firstScreen;
  let profile = 'iphone';
  let ipadLandscape = false;
  let toastTimer;
  let torrentStatus = 'All';
  let torrentPreviewIndex = 0;
  let torrentPreviewOpen = true;
  let findMode = 'find';
  let alternativesDidSearch = false;
  const presentVariant = () => variant?.present({screen:active, view, shell, body, footer, profile});

  select.innerHTML = groups.map(([name,ids]) => `<optgroup label="${esc(name)}">${ids.map((id) => `<option value="${id}">${esc(screenById.get(id).title)}</option>`).join('')}</optgroup>`).join('');

  function dimensions() {
    const {width,height} = profiles[profile];
    return profile === 'ipad' && ipadLandscape ? {width:height,height:width} : {width,height};
  }

  function fitPreview() {
    const {width,height} = dimensions();
    const availableWidth = deck.clientWidth || width;
    const availableHeight = Math.max(420, innerHeight - studioHeader.offsetHeight - 34);
    const scale = Math.min(1, availableWidth / width, availableHeight / height);
    frame.style.width = `${width * scale}px`;
    frame.style.height = `${height * scale}px`;
    view.style.setProperty('--device-width', `${width}px`);
    view.style.setProperty('--device-height', `${height}px`);
    view.style.setProperty('--device-scale', scale);
    sizeLabel.textContent = `${width} × ${height} px CSS${scale < .995 ? ` · ${Math.round(scale * 100)} %` : ''}`;
  }

  function applyProfile() {
    studio.dataset.profile = profile;
    view.dataset.profile = profile;
    view.dataset.orientation = profile === 'mac' || (profile === 'ipad' && ipadLandscape) ? 'landscape' : 'portrait';
    view.setAttribute('aria-label', `QWB on ${profiles[profile].label}`);
    deviceSelect.value = profile;
    rotate.hidden = profile !== 'ipad';
    rotate.textContent = ipadLandscape ? 'Passer en portrait' : 'Passer en paysage';
    sizeLabel.href = profiles[profile].source;
    reviewNote.textContent = active.deviceNotes?.[profile] ?? active.note;
    fitPreview();
  }

  function shareableHash(target) {
    const [id, query] = target.split('?');
    const params = new URLSearchParams(query);
    params.set('device', profile);
    if (profile === 'ipad' && ipadLandscape) params.set('orientation', 'landscape');
    else params.delete('orientation');
    return `#${id || active.id}?${params}`;
  }

  function reflectProfile() {
    const hash = shareableHash(location.hash.slice(1));
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }

  function showMessage(message) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2450);
  }

  function updateTorrentFilter() {
    const query = body.querySelector('[data-filter-torrents]')?.value.trim().toLowerCase() || '';
    body.querySelectorAll('.q-torrent-row').forEach((row) => {
      row.hidden = !row.textContent.toLowerCase().includes(query) || (torrentStatus !== 'All' && !row.classList.contains(`torrent-status-${torrentStatus.toLowerCase()}`));
    });
  }

  function updateTorrentSelection() {
    const count = body.querySelectorAll('[data-select-row]:checked').length;
    const bulk = footer.querySelector('#torrent-bulk');
    if (bulk) {
      bulk.querySelector('[data-count]').textContent = `${count} selected`;
      bulk.hidden = body.querySelector('[data-action="select-torrents"]')?.getAttribute('aria-pressed') !== 'true';
      footer.querySelector('#torrent-regular').hidden = !bulk.hidden;
    }
    updateTorrentPreview();
  }

  function updateTorrentPreview() {
    const inspector = body.querySelector('.q-inspector');
    if (!inspector) return;
    const isSelecting = body.querySelector('[data-action="select-torrents"]')?.getAttribute('aria-pressed') === 'true';
    const show = torrentPreviewOpen && !isSelecting && dimensions().width >= 1030;
    inspector.hidden = !show;
    inspector.innerHTML = show ? window.QWB.torrentInspector(torrentPreviewIndex) : '';
    body.querySelector('[data-action="toggle-inspector"]')?.setAttribute('aria-pressed', show);
    body.querySelectorAll('[data-torrent-index]').forEach((link) => {
      if (show && Number(link.dataset.torrentIndex) === torrentPreviewIndex) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  }

  function showFindResults() {
    const results = body.querySelector('[data-search-results]');
    if (!results) return;
    results.hidden = false;
    const ready = body.querySelector('[data-search-ready]');
    if (ready) ready.hidden = true;
    footer.hidden = false;
  }

  const tagFamilies = [
    ['2160p','1080p','720p','Other'], ['H264','H265','AV1'], ['DV','HDR'],
    ['Encode','WEB-DL','WEBRip','Remux'], ['LUMEN','NORTH','COAST','GRAY'],
  ];
  function applyReleaseFilters() {
    const rows = [...body.querySelectorAll('[data-release]')];
    body.querySelectorAll('[data-chip], [data-release-filter]').forEach((button) => {
      button.setAttribute('aria-pressed', filterValues.has(button.dataset.chip || button.textContent.trim()));
    });
    rows.forEach((card) => {
      const tags = [...card.querySelectorAll('.q-chip')].map((chip) => chip.textContent.trim());
      card.hidden = !tagFamilies.every((family) => {
        const selected = family.filter((tag) => filterValues.has(tag));
        if (selected.length === 0) return true;
        return family.includes('DV') ? selected.every((tag) => tags.includes(tag)) : selected.some((tag) => tags.includes(tag));
      });
    });
    const results = body.querySelector('[data-search-results]');
    if (results) {
      let empty = results.querySelector('[data-empty-releases]');
      if (!empty) {
        results.insertAdjacentHTML('beforeend', '<p data-empty-releases class="q-empty" hidden>No releases match these filters.</p>');
        empty = results.querySelector('[data-empty-releases]');
      }
      empty.hidden = rows.some((card) => !card.hidden);
    }
    if (rows.length) {
      const count = footer.querySelector('[data-pager] > span');
      if (count) {
        const shown = rows.filter((card) => !card.hidden).length;
        count.textContent = `${shown} release${shown === 1 ? '' : 's'}`;
      }
    }
  }

  function render() {
    const [id, query] = location.hash.slice(1).split('?');
    const params = new URLSearchParams(query);
    const requestedProfile = params.get('device');
    if (Object.hasOwn(profiles, requestedProfile)) {
      profile = requestedProfile;
      if (profile === 'ipad') ipadLandscape = params.get('orientation') === 'landscape';
    }
    const old = active.id;
    const destination = screenById.get(id) || firstScreen;
    if (active.id !== destination.id) variant?.beforeChange?.({from:active, to:destination, body, shell, footer, view});
    active = destination;
    const index = ordered.indexOf(active);
    select.value = active.id;
    previous.disabled = index === 0;
    next.disabled = index === ordered.length - 1;
    documentTitle.textContent = active.title;
    document.querySelector('#group').textContent = active.group;
    document.querySelector('#counter').textContent = `${index + 1} / ${ordered.length}`;
    document.querySelector('#related').innerHTML = (active.related ?? []).map((related) => `<a href="#${related}">${esc(screenById.get(related).title)} ${i('arrow-up-right',14)}</a>`).join('');
    document.title = `${active.title} · ${variant?.label ?? 'QWB'}`;
    view.dataset.screen = active.id;
    applyProfile();
    reflectProfile();
    shell.hidden = active.shell === 'none';
    shell.innerHTML = shell.hidden ? '' : `<a class="q-launch" aria-label="QWB menu" title="QWB menu" href="#navigation"><img src="qwb.png" alt=""><span>QWB</span>${i('chevron-down',11)}</a>
      <a class="q-btn q-search-launch" href="#global">${i('search',16)} Search QWB</a>
      ${active.top === 'settings' ? nav('settings','Settings',{icon:'settings',className:'icon-only'}) : active.top === 'refresh' ? nav('refresh','Library refresh',{icon:'refresh',className:'icon-only'}) : ''}`;
    body.innerHTML = `<article class="screen-content">${active.render()}</article>`;
    body.scrollTop = 0;
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    footer.innerHTML = active.footer?.() ?? '';
    footer.hidden = !active.footer;
    toast.hidden = true;
    if (active.id === 'torrents') {
      const destination = params.get('status');
      torrentStatus = destination || 'All';
      body.querySelectorAll('[data-torrent-status]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.torrentStatus === torrentStatus));
      updateTorrentFilter();
      updateTorrentPreview();
    }
    if (active.id === 'find' || active.id === 'alternatives') {
      if (old !== 'filters') alternativesDidSearch = false;
      findMode = active.id;
      if (active.id === 'alternatives') {
        if (alternativesDidSearch) showFindResults();
        else footer.hidden = true;
      }
      applyReleaseFilters();
    }
    if (active.id === 'filters') {
      footer.querySelector('a').href = `#${findMode}`;
      body.querySelectorAll('.q-chip[data-toggle]').forEach((button) => { button.dataset.releaseFilter = ''; });
      applyReleaseFilters();
    }
    if (active.id === 'tv-detail' && params.get('episode') === 'S02E03') {
      const episode = body.querySelector('.episode-s02e03');
      episode?.classList.add('q-row-focused');
      if (episode) body.scrollTop = Math.max(0, episode.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 3);
    }
    presentVariant();
  }

  function jump(id) { location.hash = shareableHash(id); }
  select.addEventListener('change', () => jump(select.value));
  previous.addEventListener('click', () => jump(ordered[ordered.indexOf(active)-1].id));
  next.addEventListener('click', () => jump(ordered[ordered.indexOf(active)+1].id));
  window.addEventListener('hashchange', render);
  theme.addEventListener('click', () => {
    const light = view.dataset.theme !== 'light';
    view.dataset.theme = light ? 'light' : 'dark';
    theme.setAttribute('aria-pressed', light);
    theme.textContent = light ? 'Thème sombre' : 'Thème clair';
  });
  deviceSelect.addEventListener('change', ({target}) => {
    profile = target.value;
    applyProfile();
    updateTorrentPreview();
    reflectProfile();
    presentVariant();
  });
  rotate.addEventListener('click', () => {
    ipadLandscape = !ipadLandscape;
    applyProfile();
    updateTorrentPreview();
    reflectProfile();
    presentVariant();
  });
  window.addEventListener('resize', fitPreview);
  if ('ResizeObserver' in window) new ResizeObserver(fitPreview).observe(deck);

  view.addEventListener('input', ({target}) => {
    if (target.matches('[data-filter-torrents]')) updateTorrentFilter();
    if (target.matches('[data-global-query]')) {
      const query = target.value.trim().toLowerCase();
      const rows = [...body.querySelectorAll('[data-global-result]')];
      rows.forEach((row) => { row.hidden = !row.dataset.globalResult.includes(query); });
      body.querySelector('[data-global-empty]').hidden = rows.some((row) => !row.hidden);
    }
  });
  view.addEventListener('change', ({target}) => {
    if (target.matches('[data-rows]')) target.closest('[data-pager]').querySelector('.q-pager-steps').hidden = target.value === 'All';
    if (target.matches('[data-select-row]')) updateTorrentSelection();
    if (target.matches('[data-sort-choice]')) {
      const list = body.querySelector('[data-torrent-list]');
      const [column, direction] = target.value.split(':');
      window.QWB.sortTorrents(list, column, Number(direction));
    }
  });

  view.addEventListener('click', (event) => {
    const {target} = event;
    const torrent = target.closest('[data-torrent-index]');
    if (torrent && dimensions().width >= 1030 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      torrentPreviewIndex = Number(torrent.dataset.torrentIndex);
      torrentPreviewOpen = true;
      updateTorrentPreview();
      return;
    }
    const clicked = target.closest('button');
    if (!clicked) return;
    const {action,chip,releaseFilter} = clicked.dataset;
    if (clicked.matches('[data-torrent-status]')) {
      torrentStatus = clicked.dataset.torrentStatus;
      body.querySelectorAll('[data-torrent-status]').forEach((button) => button.setAttribute('aria-pressed', button === clicked));
      updateTorrentFilter();
    } else if (chip || releaseFilter !== undefined) {
      const label = chip || clicked.textContent.trim();
      filterValues.has(label) ? filterValues.delete(label) : filterValues.add(label);
      applyReleaseFilters();
    } else if (clicked.matches('[data-toggle]')) {
      const pressed = clicked.getAttribute('aria-pressed') === 'true';
      clicked.setAttribute('aria-pressed', !pressed);
      if (clicked.dataset.toggle && clicked.dataset.toggle !== 'true') {
        if (!clicked.dataset.originalLabel) clicked.dataset.originalLabel = clicked.textContent.trim();
        clicked.replaceChildren(pressed ? clicked.dataset.originalLabel : clicked.dataset.toggle);
      }
    } else if (action === 'add') {
      clicked.disabled = true;
      clicked.textContent = 'Adding…';
      const releaseTitle = clicked.closest('[data-release]')?.querySelector('h3')?.textContent;
      setTimeout(() => {
        clicked.innerHTML = `${i('check',15)} Added stopped`;
        variant?.onAdded?.(releaseTitle);
      }, 780);
    } else if (action === 'tracker-search') {
      if (active.id === 'alternatives') alternativesDidSearch = true;
      showFindResults();
      applyReleaseFilters();
    } else if (action === 'close-inspector') {
      torrentPreviewOpen = false;
      updateTorrentPreview();
    } else if (action === 'toggle-inspector') {
      torrentPreviewOpen = !torrentPreviewOpen;
      updateTorrentPreview();
    } else if (action === 'page-next' || action === 'page-back') {
      const label = clicked.closest('[data-pager]').querySelector('[data-page]');
      const [current,max] = label.textContent.split('/').map(Number);
      label.textContent = `${Math.max(1, Math.min(max, current + (action === 'page-next' ? 1 : -1)))} / ${max}`;
    } else if (action === 'select-torrents') {
      const pressed = clicked.getAttribute('aria-pressed') === 'true';
      clicked.setAttribute('aria-pressed', !pressed);
      body.querySelectorAll('[data-select-row]').forEach((check) => { check.hidden = pressed; if (pressed) check.checked = false; });
      updateTorrentSelection();
    } else if (action === 'torrent-filters' || action === 'torrent-sort') {
      const controls = body.querySelector('#torrent-controls');
      controls.hidden = !controls.hidden && controls.dataset.action === action;
      controls.dataset.action = action;
      controls.innerHTML = action === 'torrent-sort'
        ? `${sub('Sort torrents')}<select class="q-select" data-sort-choice aria-label="Sort torrents">
            <option value="" disabled>Choose sort order</option>
            <option value="name:1">Name A–Z</option><option value="name:-1">Name Z–A</option>
            <option value="added:-1">Newest added</option><option value="added:1">Oldest added</option>
            <option value="progress:-1">Highest progress</option><option value="progress:1">Lowest progress</option>
          </select>`
        : `${sub('Trackers')}<div class="q-wrap">${['Aither','Blutopia','Hawk Uno','C411'].map((name)=>`<label class="q-line"><input type="checkbox">${name}</label>`).join('')}</div>`;
      if (action === 'torrent-sort') {
        const {sortColumn, sortDirection} = body.querySelector('[data-torrent-list]').dataset;
        const choice = controls.querySelector('[data-sort-choice]');
        choice.value = `${sortColumn}:${sortDirection}`;
        if (choice.selectedIndex < 0) choice.value = '';
      }
    } else if (action === 'tab') {
      clicked.parentElement.querySelectorAll('button').forEach((tab) => tab.setAttribute('aria-pressed', tab === clicked));
      if (active.id === 'add-torrent') {
        const panel = body.querySelector('[data-add-input]');
        panel.innerHTML = clicked.textContent === 'Magnet or URL' ? '<label class="q-form">Magnet or torrent URL<input type="text" class="q-field" placeholder="magnet:?xt=…"></label>' : '<strong>Choose torrent files</strong><input type="file" accept=".torrent" multiple aria-label="Choose torrent files">';
      }
      if (active.id === 'batch-rename') body.querySelector('details').open = clicked.textContent === 'Copy from torrent';
    } else if (action === 'hdr-plot') {
      const chart = body.querySelector('[data-hdr]');
      chart.hidden = !chart.hidden;
    } else if (action === 'refresh-item') {
      body.querySelector('[data-refresh-progress]').hidden = false;
    } else if (action === 'toast') {
      showMessage(clicked.dataset.message || `${clicked.textContent.trim() || clicked.getAttribute('aria-label')} · Preview`);
    }
  });

  window.addEventListener('keydown', (event) => {
    if (variant?.key?.(event, active)) return;
    if (event.key === 'Escape' && active.shell === 'none' && !['login','enroll'].includes(active.id)) jump('torrents');
  });
  render();
})();
