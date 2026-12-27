(() => {
  'use strict';

  const screens = [];
  const screen = (value) => screens.push(value);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);
  const i = (name, size = 18) => `<svg class="q-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${window.qwbIcons[name] ?? window.qwbIcons.circle}</svg>`;
  const toneIcon = (name, tone) => i(name).replace('q-icon', `q-icon ${tone}`);
  const control = (label, icon, iconOnly) => `${icon ? i(icon, 16) : ''}${iconOnly ? '' : esc(label)}`;
  const nav = (id, label, {icon, kind='ghost', className='', attrs=''} = {}) =>
    `<a class="q-btn ${kind} ${className}" href="#${id}" ${attrs} ${className.includes('icon-only') ? `aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${control(label, icon, className.includes('icon-only'))}</a>`;
  const btn = (label, {icon, kind='ghost', action='toast', className='', attrs=''} = {}) =>
    `<button type="button" class="q-btn ${kind} ${className}" data-action="${action}" ${attrs} ${className.includes('icon-only') ? `aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${control(label, icon, className.includes('icon-only'))}</button>`;
  const pill = (label, tone='neutral') => `<span class="q-chip ${tone}">${esc(label)}</span>`;
  const tracker = (name) => `<span class="q-chip q-tracker ${name.toLowerCase()}">${esc(name)}</span>`;
  const poster = (index, className='') => `<span class="q-poster ${className}" data-artwork="${index}" aria-hidden="true" style="--x:${index % 3 * 50}%;--y:${Math.floor(index / 3) * 100}%"></span>`;
  const row = ({title, subtitle='', leading='', trailing='', meta='', href='', className=''}) => {
    const name = href ? `<a class="q-row-title q-row-link" title="${esc(title)}" href="#${href}">${esc(title)}</a>` : `<span class="q-row-title" title="${esc(title)}">${esc(title)}</span>`;
    return `<div class="q-row ${className}">${leading ? `<div class="q-row-lead">${leading}</div>` : ''}<div class="q-row-main">${name}${subtitle ? `<span class="q-row-sub">${esc(subtitle)}</span>` : ''}${meta ? `<div class="q-row-meta">${meta}</div>` : ''}</div>${trailing ? `<div class="q-row-tail">${trailing}</div>` : ''}</div>`;
  };
  const page = (title, subtext='', actions='') => `<header class="q-page"><div><h1>${esc(title)}</h1>${subtext ? `<p>${esc(subtext)}</p>` : ''}</div>${actions ? `<div class="q-actions">${actions}</div>` : ''}</header>`;
  const sub = (title, action='') => `<div class="q-sub"><h2>${esc(title)}</h2>${action}</div>`;
  const tabs = (items) => `<div class="q-segment" role="group">${items.map(({label,href,selected=false}) => href ? `<a href="#${href}"${selected ? ' aria-current="page"' : ''}>${esc(label)}</a>` : `<button type="button" data-action="tab" aria-pressed="${selected}">${esc(label)}</button>`).join('')}</div>`;
  const filter = (label, count, icon) => `<button type="button" class="q-filter" data-toggle aria-pressed="false">${icon ? i(icon, 14) : ''}${esc(label)}${count === undefined || count === null ? '' : `<span>${esc(count)}</span>`}</button>`;
  const progress = (percent, tone='purple') => `<div class="q-progress ${tone}" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>`;
  const field = (placeholder, {icon='search',value='',attrs=''} = {}) => `<label class="q-input">${i(icon,16)}<input type="text" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" value="${esc(value)}" ${attrs}></label>`;
  const pager = (countText, pageText='1 / 4') => `<div class="q-pager" data-pager><span>${esc(countText)}</span><div class="q-pager-steps">${btn('Previous page',{icon:'chevron-left',className:'icon-only',action:'page-back'})}<span data-page>${esc(pageText)}</span>${btn('Next page',{icon:'chevron-right',className:'icon-only',action:'page-next'})}</div><select class="q-select" data-rows aria-label="Rows per page"><option>Auto</option><option>20</option><option>50</option><option>All</option></select></div>`;
  const stack = (...blocks) => `<div class="q-stack">${blocks.join('')}</div>`;
  const list = (items) => `<div class="q-list">${items.join('')}</div>`;
  const sheet = (title, back, subtitle='') => `<div class="q-line q-sheet-heading">${nav(back, 'Back', {icon:'arrow-left',className:'icon-only'})}<div class="q-fill">${page(title, subtitle)}</div></div>`;
  const pick = (label, checked=false) => `<label class="q-line q-check"><input type="checkbox" ${checked ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  const stats = (items) => `<dl class="q-meta-grid">${items.map(([label,value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
  const tags = (items) => `<div class="q-tagset">${items.join('')}</div>`;
  window.QWB = { screen, screens, esc, i, nav, btn, pill, row, poster, page, sub, tabs, filter, progress, field, pager };

  const qbit = 'qBittorrent';
  const flows = 'Parcours';
  const torrentRows = [
    {title:'Harbor Lights S02E03 2160p WEB-DL DV', subtitle:'Downloading · 9.4 GB', relay:'14.8 MB/s', tracker:'ATH', icon:'download', tone:'purple', group:'Downloading', percent:68, added:'2026-12-27'},
    {title:'The Glass Coast (2025) UHD BluRay Remux', subtitle:'Seeding · 58.2 GB', relay:'2.3 MB/s', tracker:'BLU', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-12-22'},
    {title:'Northern Current S01 1080p WEB-DL', subtitle:'Seeding · 34.8 GB', relay:'908 kB/s', tracker:'UNO', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-12-20'},
    {title:'The Grey Room (2024) 1080p BluRay', subtitle:'Stopped · 12.6 GB', relay:'—', tracker:'C411', icon:'player-stop', tone:'', group:'Stopped', percent:0, added:'2026-12-18'},
    {title:'Night Ferry (2026) 2160p HDR WEB-DL', subtitle:'Checking · 20.1 GB', relay:'—', tracker:'ATH', icon:'refresh', tone:'warn', group:'Checking', percent:42, added:'2026-12-16'},
    {title:'Harbor Lights S01 1080p BluRay', subtitle:'Missing files · 48.5 GB', relay:'Review', tracker:'BLU', icon:'alert-circle', tone:'bad', group:'Error', percent:0, added:'2026-12-15'},
    {title:'Field Notes S2026E02 1080p WEBRip', subtitle:'Seeding · 2.4 GB', relay:'32 kB/s', tracker:'UNO', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-12-11'},
    {title:'Northern Current S01E05 2160p HDR', subtitle:'Stopped · 14.8 GB', relay:'—', tracker:'ATH', icon:'player-stop', tone:'', group:'Stopped', percent:28, added:'2026-12-06'},
    {title:'The Glass Coast Extras 1080p AVC', subtitle:'Seeding · 3.2 GB', relay:'125 kB/s', tracker:'BLU', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-12-01'},
    {title:'Harbor Lights S02E02 The Signal 1080p WEB-DL', subtitle:'Seeding · 3.6 GB', relay:'310 kB/s', tracker:'ATH', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-11-29'},
    {title:'Last Crossing (2024) 2160p UHD BluRay', subtitle:'Stopped · 24.7 GB', relay:'—', tracker:'UNO', icon:'player-stop', tone:'', group:'Stopped', percent:100, added:'2026-11-27'},
    {title:'Night Ferry (2026) 1080p WEB-DL', subtitle:'Downloading · 7.3 GB', relay:'6.4 MB/s', tracker:'BLU', icon:'download', tone:'purple', group:'Downloading', percent:43, added:'2026-11-25'},
    {title:'Northern Current S01E04 1080p BluRay', subtitle:'Seeding · 4.1 GB', relay:'112 kB/s', tracker:'ATH', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-11-24'},
    {title:'Field Notes S2026E01 1080p WEBRip', subtitle:'Seeding · 1.8 GB', relay:'42 kB/s', tracker:'C411', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-11-23'},
    {title:'The Grey Room (2024) 2160p HDR AV1', subtitle:'Missing files · 18.4 GB', relay:'Review', tracker:'UNO', icon:'alert-circle', tone:'bad', group:'Error', percent:0, added:'2026-11-02'},
    {title:'Harbor Lights S02E01 High Tide 2160p WEB-DL', subtitle:'Seeding · 8.7 GB', relay:'212 kB/s', tracker:'BLU', icon:'arrow-up', tone:'good', group:'Seeding', percent:100, added:'2026-10-28'},
    {title:'The Lantern House S01E02 1080p WEB-DL', subtitle:'Downloading · 4.5 GB', relay:'2.7 MB/s', tracker:'ATH', icon:'download', tone:'purple', group:'Downloading', percent:19, added:'2026-10-23'},
    {title:'Northern Current S01E03 1080p BluRay', subtitle:'Stopped · 4.5 GB', relay:'—', tracker:'BLU', icon:'player-stop', tone:'', group:'Stopped', percent:87, added:'2026-10-06'},
  ];
  const uploads = ['280 kB/s','2.3 MB/s','908 kB/s','—','—','—','32 kB/s','—','125 kB/s'];
  const torrentSize = (torrent) => torrent.subtitle.split(' · ').at(-1);
  const torrentUpload = (torrent, index) => uploads[index] ?? (torrent.group === 'Seeding' ? torrent.relay : '—');
  const addedDate = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric', timeZone:'UTC'});
  const dateAdded = (torrent) => addedDate.format(new Date(torrent.added));
  const torrentColumns = [
    ['name','Name'], ['status','Status'], ['progress','Progress'], ['tracker','Tracker'],
    ['download','Download'], ['upload','Upload'], ['size','Size'], ['added','Added'],
  ];
  const torrentCollator = new Intl.Collator('en',{numeric:true});
  const torrentMeasure = (text) => {
    const size = text.match(/^([\d.]+)\s*(kB|MB|GB|TB)/);
    return size ? Number(size[1]) * ({kB:1,MB:1000,GB:1000000,TB:1000000000})[size[2]] : 0;
  };
  window.QWB.sortTorrents = (list, column, direction) => {
    const value = (row) => {
      const cell = row.querySelector(`[data-torrent-column="${column}"]`);
      const text = cell.textContent.trim();
      switch (column) {
        case 'name': return cell.querySelector('.q-row-title').textContent;
        case 'added': return Date.parse(cell.querySelector('time').dateTime);
        case 'progress': return Number(cell.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'));
        case 'download': case 'upload': case 'size': return torrentMeasure(text);
        default: return text;
      }
    };
    const rows = [...list.querySelectorAll('.q-torrent-row')].map((row) => ({row, value:value(row)}));
    rows.sort((a,b) => direction * (typeof a.value === 'number' ? a.value - b.value : torrentCollator.compare(a.value,b.value)));
    list.append(...rows.map(({row}) => row));
    list.dataset.sortColumn = column;
    list.dataset.sortDirection = direction;
    list.querySelectorAll('.q-torrent-heading [aria-sort]').forEach((header) => {
      header.setAttribute('aria-sort', header.dataset.torrentColumn === column ? (direction === 1 ? 'ascending' : 'descending') : 'none');
    });
  };
  const torrentList = () => `<div class="q-torrent-workspace">
    <div class="q-list" data-torrent-list>
      <div class="q-torrent-heading" aria-hidden="true"><span></span>${torrentColumns.map(([key,label]) => `<span data-torrent-column="${key}">${label}</span>`).join('')}</div>
      ${torrentRows.map((torrent, index) => `<div class="q-row q-torrent-row torrent-status-${torrent.group.toLowerCase()}">
        <div class="q-row-lead"><input hidden type="checkbox" data-select-row aria-label="Select ${esc(torrent.title)}">${toneIcon(torrent.icon,torrent.tone)}</div>
        <div class="q-row-main" data-torrent-column="name"><a class="q-row-title q-row-link" title="${esc(torrent.title)}" href="#torrent?item=${index}" data-torrent-index="${index}">${esc(torrent.title)}</a><span class="q-row-sub">${esc(torrent.subtitle)}</span></div>
        <div class="q-row-tail">${tracker(torrent.tracker)}<span class="q-minor">${esc(torrent.relay)}</span></div>
        <span class="q-torrent-wide" data-torrent-column="status">${esc(torrent.subtitle.split(' · ')[0])}</span>
        <div class="q-torrent-progress" data-torrent-column="progress">${progress(torrent.percent,torrent.tone || 'neutral')}<span aria-hidden="true">${torrent.percent}%</span></div>
        <span class="q-torrent-wide" data-torrent-column="tracker">${tracker(torrent.tracker)}</span>
        <span class="q-torrent-wide numeric" data-torrent-column="download">${torrent.group === 'Downloading' ? esc(torrent.relay) : '—'}</span>
        <span class="q-torrent-wide numeric" data-torrent-column="upload">${torrentUpload(torrent,index)}</span>
        <span class="q-torrent-wide numeric" data-torrent-column="size">${esc(torrentSize(torrent))}</span>
        <span class="q-torrent-added" data-torrent-column="added"><span class="q-torrent-added-label">Added </span><time datetime="${torrent.added}">${dateAdded(torrent)}</time></span>
      </div>`).join('')}
    </div>
    <aside class="q-inspector q-card" aria-label="Torrent inspector"></aside>
  </div>`;
  const transferBar = `<div class="q-transferbar"><span>${toneIcon('arrow-down','purple')} 14.8 MB/s</span><span>${toneIcon('arrow-up','good')} 3.6 MB/s</span></div>`;

  screen({
    id:'torrents', title:'Torrents', group:qbit, top:'settings',
    note:'Chaque torrent affiche sa progression et sa date d’ajout sous le nom. Le menu Sort permet aussi de trier sur ces deux valeurs.',
    deviceNotes:{ipad:'Les colonnes Progress et Added sont triables. En paysage, le torrent choisi s’ouvre à droite de la liste.',mac:'Les colonnes Progress et Added tiennent sur les lignes de 36 px. Cliquer sur un torrent ouvre son inspecteur à droite sans quitter la liste.'},
    related:['torrent','find','monitoring'],
    render:() => stack(page('Torrents', '', nav('add-torrent','Add',{icon:'plus',kind:'primary'})),
      `<div class="q-torrent-toolbar">${field('Filter by name or hash',{attrs:'data-filter-torrents'})}
      <div class="q-line q-sortbar">${btn('Filters',{icon:'adjustments-horizontal',action:'torrent-filters'})}${btn('Sort',{icon:'arrows-sort',action:'torrent-sort'})}${btn('Select',{icon:'list-check',action:'select-torrents'})}</div></div>`,
      `<div class="q-wrap q-torrent-facets">${['All 128', 'Seeding 72', 'Downloading 3', 'Error 2'].map((value,index) => `<button class="q-filter" type="button" data-torrent-status="${value.split(' ')[0]}" aria-pressed="${index===0}">${esc(value)}</button>`).join('')}</div>`,
      `<div class="q-card q-stack" id="torrent-controls" hidden></div>`, torrentList()),
    footer:() => `<div id="torrent-bulk" hidden class="q-line q-align-between"><strong data-count>0 selected</strong>${nav('torrent-actions','Actions',{icon:'dots',kind:'primary'})}</div><div id="torrent-regular">${transferBar}${pager('128 torrents','1 / 7')}</div>`,
  });

  const torrentTitle = 'Harbor Lights S02E03';
  const torrentSubtitle = '2160p WEB-DL · 9.4 GB · ATH';
  const torrentIndex = () => {
    const index = Number(new URLSearchParams(location.hash.split('?')[1]).get('item'));
    return Number.isInteger(index) && torrentRows[index] ? index : 0;
  };
  window.QWB.torrentInspector = (index) => {
    const torrent = torrentRows[index];
    if (!torrent) return '';
    return stack(`<header class="q-line q-align-between"><div class="q-minor">Selected torrent</div>${btn('Hide details',{icon:'x',action:'close-inspector',className:'icon-only'})}</header>`,
      `<h2>${esc(torrent.title)}</h2>`, tags([pill(torrent.group,torrent.tone || 'neutral'),tracker(torrent.tracker)]), progress(torrent.percent,torrent.tone || 'neutral'),
      stats([['Progress',`${torrent.percent}%`],['Added',dateAdded(torrent)],['Size',torrentSize(torrent)],['Download',torrent.group==='Downloading'?torrent.relay:'—'],['Upload',torrentUpload(torrent,index)]]),
      `<div class="q-line">${nav(`torrent?item=${index}`,'Open details',{icon:'arrow-up-right',kind:'primary'})}${nav(`torrent-content?item=${index}`,'Content',{icon:'files'})}</div>`);
  };
  const torrentTabData = [['General','torrent'], ['Trackers','torrent-trackers'], ['Peers','torrent-peers'], ['Content','torrent-content']];
  const torrentHeader = (active) => {
    const index = torrentIndex();
    const torrent = torrentRows[index];
    return `<div class="q-line q-sheet-heading">${nav('torrents','Back to torrents',{icon:'arrow-left',className:'icon-only'})}<div class="q-fill">${page(index===0?torrentTitle:torrent.title,index===0?torrentSubtitle:torrent.subtitle)}</div>${nav('torrent-actions','Actions',{icon:'dots',className:'icon-only'})}</div>${tabs(torrentTabData.map(([label,href]) => ({label,href:`${href}?item=${index}`,selected:active===href})))}`;
  };
  const detail = (id,title,note,body, related=['torrents','torrent-actions','alternatives']) => screen({id,title,group:qbit,note,shell:'none',render:()=>stack(torrentHeader(id),body()),related});

  detail('torrent','Torrent · General','La fiche prend toute la hauteur. Le transfert s’affiche en tête, puis les données utiles au diagnostic.',() =>
    `<section class="q-card q-stack">${sub('Downloading',pill('68%','purple'))}${progress(68)}${stats([['Downloaded','6.4 of 9.4 GB'],['Time remaining','3 min 24 s'],['Download','14.8 MB/s'],['Upload','280 kB/s']])}</section>` +
    `<section class="q-card q-stack">${sub('Torrent')}${stats([['Added','Dec 27, 15:02'],['Seeds / peers','24 / 8'],['Ratio','0.17'],['Category','TV shows']])}<p class="q-minor">Save path</p><p class="q-path">/tvshows/Harbor.Lights.2024/Season.02</p></section>` +
    `<div class="q-line">${nav('alternatives','Find alternatives',{icon:'search',kind:'primary'})}${nav('torrent-content','Content',{icon:'files'})}</div>`);

  detail('torrent-trackers','Torrent · Trackers','Les erreurs de tracker restent visibles sous l’adresse, avec les compteurs d’essaim alignés à droite.',() => list([
    row({title:'tracker.example',subtitle:'Working · Updated just now',leading:tracker('ATH'),trailing:'<strong>24 seeds</strong><span class="q-minor">8 peers</span>'}),
    row({title:'DHT',subtitle:'Disabled for private torrent',leading:i('route'),trailing:pill('Disabled')}),
    row({title:'Peer exchange',subtitle:'Disabled for private torrent',leading:i('route'),trailing:pill('Disabled')}),
  ]));

  detail('torrent-peers','Torrent · Peers','Le client et la progression passent sous le pair. Le débit reste lisible pour comparer les connexions.',() => list([
    row({title:'192.0.2.14',subtitle:'qBittorrent 5.2 · 100%',leading:i('device-desktop'),trailing:'<strong>6.2 MB/s</strong><span class="q-minor">↓ download</span>'}),
    row({title:'198.51.100.27',subtitle:'Transmission 4 · 100%',leading:i('device-desktop'),trailing:'<strong>4.8 MB/s</strong><span class="q-minor">↓ download</span>'}),
    row({title:'203.0.113.91',subtitle:'qBittorrent 5.2 · 52%',leading:i('device-desktop'),trailing:'<strong>2.7 MB/s</strong><span class="q-minor">↓ download</span>'}),
  ]));

  detail('torrent-content','Torrent · Content','Le nom de fichier garde la place disponible. MediaInfo et le renommage restent accessibles au toucher.',() =>
    `<div class="q-line q-align-between">${sub('3 files')}${nav('batch-rename','Batch rename',{icon:'pencil'})}</div>` + list([
      row({title:'Harbor.Lights.S02E03.Signal.Fire.2160p.mkv',subtitle:'9.4 GB · Normal priority',leading:i('file-video'),trailing:nav('mediainfo','MediaInfo',{icon:'info-circle',className:'icon-only'})}),
      row({title:'Harbor.Lights.S02E03.en.srt',subtitle:'44 kB · Normal priority',leading:i('file-text'),trailing:pill('100%','good')}),
      row({title:'Harbor.Lights.S02E03.fr.srt',subtitle:'38 kB · Normal priority',leading:i('file-text'),trailing:pill('100%','good')}),
    ]), ['torrent','batch-rename','mediainfo']);

  screen({id:'torrent-actions',title:'Torrent · Actions',group:flows,shell:'none',related:['torrent','alternatives','batch-rename'],
    note:'Le panneau reprend les actions existantes avec des cibles tactiles. Les suppressions restent dans leur groupe de confirmation.',
    render:() => stack(sheet('Torrent actions','torrent',torrentTitle),list([
      row({title:'Find alternatives',leading:i('search'),href:'alternatives',trailing:i('chevron-right',15)}),
      row({title:'Stop',subtitle:'Pause transfer',leading:i('player-stop'),trailing:btn('Stop',{action:'toast'})}),
      row({title:'Re-check',leading:i('recycle'),trailing:btn('Re-check',{action:'toast'})}),
      row({title:'Set location',leading:i('folder'),trailing:btn('Choose',{action:'toast'})}),
      row({title:'Rename files',leading:i('pencil'),href:'batch-rename',trailing:i('chevron-right',15)}),
    ]), `<details class="q-disclosure"><summary>${toneIcon('trash','bad')} Remove torrent</summary><div class="q-stack"><p class="q-muted">${esc(torrentTitle)}</p>${pick('Also delete downloaded files')}${btn('Confirm removal',{icon:'trash',kind:'danger',attrs:'data-message="Simulated removal"'})}</div></details>`),
  });

  screen({id:'add-torrent',title:'Ajouter un torrent',group:flows,shell:'none',related:['torrents','find','history'],
    note:'Le formulaire montre le chemin et l’état initial juste avant la confirmation. Le bouton principal reste en bas lorsque le clavier est ouvert.',
    render:() => stack(sheet('Add torrent','torrents'),tabs([{label:'Torrent file',selected:true},{label:'Magnet or URL'}]),
      `<div class="q-card q-stack" data-add-input><strong>Choose torrent files</strong><input type="file" accept=".torrent" multiple aria-label="Choose torrent files"></div>`,
      `<div class="q-form"><label>Save path<input class="q-field" value="/downloads"></label><label>Category<select><option>None</option><option>TV shows</option><option>Movies</option></select></label></div>`,
      `<div class="q-card q-stack">${pick('Add stopped',true)}${pick('Skip hash check')}${pick('Use automatic torrent management')}</div>`),
    footer:() => btn('Add stopped',{icon:'plus',kind:'primary',className:'block',action:'add'}),
  });

  screen({id:'batch-rename',title:'Renommage groupé',group:flows,shell:'none',related:['torrent-content','torrent-actions'],
    note:'L’aperçu linéaire avant/après reste lisible sur une petite largeur. La copie depuis un torrent donne accès aux correspondances sans changer d’écran.',
    render:() => stack(sheet('Batch rename','torrent-content',torrentTitle),tabs([{label:'Regex replace',selected:true},{label:'Copy from torrent'}]),
      `<div class="q-form"><label>Find pattern<input class="q-field" value="(S02E03)\\.(.*)"></label><label>Replace with<input class="q-field" value="$1 - $2"></label></div>`,
      `<details class="q-disclosure"><summary>Copy from torrent</summary><div class="q-form"><label>Source torrent<select><option>Harbor Lights S02E03 1080p</option><option>Harbor Lights S02 2160p</option></select></label><label>Map files by<select><option>File size</option><option>Index</option><option>Similar name</option><option>Manual</option></select></label></div></details>`,
      sub('Preview · 2 changes'),`<section class="q-card q-stack tight"><p class="q-path">Harbor.Lights.S02E03.Signal.Fire.mkv</p>${toneIcon('arrow-down','purple')}<p class="q-title">Harbor.Lights.S02E03 - Signal.Fire.mkv</p></section>`),
    footer:() => btn('Rename 2 files',{icon:'pencil',kind:'primary',className:'block',attrs:'data-message="Rename simulated"'}),
  });

  const releases = [
    {name:'Harbor Lights S02E03 Signal Fire 2160p WEB-DL DDP5.1 DV H.265-LUMEN', tracking:'ATH', size:'9.4 GB', diff:'+0 B', seeds:24, chips:[['2160p','blue'],['H265','purple'],['DV','purple'],['WEB-DL','good']]},
    {name:'Harbor Lights S02E03 1080p AMZN WEB-DL H.264-NORTH', tracking:'BLU', size:'4.1 GB', diff:'−5.3 GB', seeds:37, chips:[['1080p','blue'],['H264','blue'],['WEB-DL','good']]},
    {name:'Harbor Lights S02E03 2160p AMZN WEB-DL HDR10 AV1-COAST', tracking:'UNO', size:'8.9 GB', diff:'−0.5 GB', seeds:12, chips:[['2160p','blue'],['AV1','purple'],['HDR','warn'],['WEB-DL','good']]},
    {name:'Harbor Lights S02E03 1080p BluRay x264-GRAY', tracking:'C411', size:'7.3 GB', diff:'−2.1 GB', seeds:16, chips:[['1080p','blue'],['H264','blue'],['Encode','warn']]},
  ];
  const resultRows = (alternatives) => releases.map(({name,tracking,size,diff,seeds,chips}) => `<article class="q-card q-release" data-release>
    <h3>${esc(name)}</h3>${tags(chips.map(([label,tone]) => `<button class="q-chip ${tone}" type="button" data-chip="${label}" aria-pressed="false">${label}</button>`).concat(pill(name.split('-').at(-1))))}
    <div class="q-release-footer"><div class="q-line">${tracker(tracking)} <span>${size}</span><span>${alternatives ? `${diff}` : `${i('arrow-up',12)} ${seeds}`}</span></div>${btn('Add stopped',{icon:'plus',kind:'primary',action:'add'})}</div>
  </article>`).join('');
  const searchSetup = (alternatives) => `<div class="q-stack tight">${field('Tracker search query',{value:alternatives ? 'Harbor Lights S02E03' : '',attrs:'data-query'})}
    <div class="q-line q-align-between"><details class="q-disclosure q-fill"><summary>${i('radar',16)} Trackers · 3</summary><div class="q-stack tight">${['Aither','Blutopia','Hawk Uno','C411','AnimeZ'].map((name,index) => pick(name,index<3)).join('')}</div></details>${btn('Search',{icon:'search',kind:'primary',action:'tracker-search'})}</div>
    <details class="q-disclosure"><summary>${i('tune',16)} Advanced search</summary><div class="q-form"><div class="q-grid"><label>TVDB ID<input class="q-field" value="421590"></label><label>TMDB ID<input class="q-field" placeholder="Optional"></label><label>Season<input class="q-field" value="2"></label><label>Episode<input class="q-field" value="3"></label></div>${pick('Use title only')}</div></details>
  </div>`;
  const findRender = (alternatives) => stack(sheet(alternatives ? 'Find alternatives' : 'Find torrents', alternatives ? 'torrent' : 'tv-detail', torrentTitle),
    `<div class="q-find-layout"><section class="q-find-toolbar">${searchSetup(alternatives)}</section>
      <div class="q-find-results" data-search-results ${alternatives ? 'hidden' : ''}>${sub('Results',nav('filters','Filters',{icon:'adjustments-horizontal'}))}<div style="margin-top:7px">${resultRows(alternatives)}</div></div>
      ${alternatives ? '<div class="q-note q-find-results" data-search-ready>Search the selected trackers for another release.</div>' : ''}
    </div>`);

  screen({id:'find',title:'Recherche de torrents',group:flows,shell:'none',related:['filters','alternatives','tv-detail'],
    note:'Le titre et les trackers restent au premier plan. Les ID avancés se déplient sur demande, et chaque résultat confirme son propre ajout sans quitter la recherche.',
    render:() => findRender(false), footer:() => pager('4 releases','1 / 2'),
  });
  screen({id:'alternatives',title:'Find alternatives',group:flows,shell:'none',related:['find','filters','torrent'],
    note:'Le titre, la saison et l’épisode remplissent la requête. La recherche attend une validation. Après Search, chaque résultat affiche son écart de taille.',
    render:() => findRender(true), footer:() => pager('4 releases','1 / 2'),
  });
  screen({id:'filters',title:'Filtres des releases',group:flows,shell:'none',related:['find','alternatives'],
    note:'Les mêmes couleurs relient les tags du résultat à leurs filtres. Les familles restent indépendantes et acceptent plusieurs valeurs.',
    render:() => stack(sheet('Filter releases','find'),field('Filter releases'),
      ...[['Resolution',['2160p','1080p','720p','Other']],['Codec',['H264','H265','AV1']],['Video formats',['DV','HDR']],['Release type',['Encode','WEB-DL','WEBRip','Remux']],['Release group',['LUMEN','NORTH','COAST','GRAY']]].map(([label,values]) => `<div class="q-stack tight">${sub(label)}${tags(values.map((value) => `<button type="button" class="q-chip ${['2160p','1080p','H264'].includes(value) ? 'blue' : ['HDR','Encode','Remux'].includes(value) ? 'warn' : ['H265','DV','AV1'].includes(value) ? 'purple' : 'good'}" data-toggle aria-pressed="false">${value}</button>`))}</div>`),
      `<div class="q-card">${pick('Cross-seed opportunities')}</div>`),
    footer:() => nav('find','Show results',{kind:'primary',className:'block'}),
  });

  screen({id:'mediainfo',title:'MediaInfo',group:flows,shell:'none',related:['torrent-content','tv-detail','movie-detail'],
    note:'La fiche commence par le fichier, puis présente vidéo, audio et sous-titres séparément. Le diagnostic HDR reste accessible depuis la piste vidéo.',
    render:() => stack(sheet('MediaInfo','torrent-content','Harbor.Lights.S02E03.Signal.Fire.mkv'),
      `<div class="q-card q-stack tight">${sub('File',pill('Saved','good'))}<p class="q-path">/tvshows/Harbor.Lights.2024/Season.02/Harbor.Lights.S02E03.mkv</p><p class="q-muted">Matroska · 9.4 GB · 48 min</p></div>`,
      `<div class="q-card q-stack">${sub('Video')}${tags([pill('2160p','blue'),pill('H265','purple'),pill('DVP8','purple'),pill('HDR10','warn')])}${stats([['Image','3840 × 2160'],['Frame rate','23.976 fps'],['Bit depth','10 bits'],['Aspect ratio','16:9']])}${btn('Dolby Vision plot',{icon:'chart-line',action:'hdr-plot'})}<div class="q-bars" data-hdr hidden>${[20,34,32,55,61,44,74,60,55,71,57,38,64,76,43,51,60,71,56,48].map(n=>`<span style="height:${n}%"></span>`).join('')}</div></div>`,
      list([row({title:'Audio',subtitle:'🇬🇧 English · E-AC-3 5.1',leading:i('volume')}),row({title:'Subtitles',subtitle:'🇬🇧 English · 🇫🇷 French',leading:i('subtitles')})])),
    footer:() => btn('Refresh MediaInfo',{icon:'refresh',className:'block',attrs:'data-message="MediaInfo updated"'}),
  });

  const menuGroups = [
    [qbit,[['torrents','Torrents','transfer'],['monitoring','Monitoring','activity'],['history','Add history','history']]],
    ['Media library',[['files','Files','folders'],['tv','TV Shows','device-tv'],['movies','Movies','movie'],['calendar','Calendar','calendar'],['discover','Discover','compass'],['watchlist','Watchlist','bookmark'],['youtube','YouTube','brand-youtube']]],
    ['QWB',[['account','Account','user-circle'],['about','About','info-circle']]],
  ];
  screen({id:'navigation',title:'Menu QWB',group:flows,shell:'none',related:['global','settings','tv'],
    note:'Le bouton QWB ouvre le menu existant par catégories. Une seule couche de navigation occupe le téléphone et se ferme par le bouton Retour.',
    render:() => stack(sheet('QWB','torrents'), ...menuGroups.map(([label,items])=>`<div class="q-stack tight">${sub(label)}<div class="q-list">${items.map(([id,text,icon])=>`<a href="#${id}" class="q-menu-row">${i(icon)} ${esc(text)} ${i('chevron-right',15)}</a>`).join('')}</div></div>`)),
  });

  const globalResults = [
    ['TV Shows','Harbor Lights','2 seasons · Running','tv-detail',0],
    ['Movies','The Glass Coast','2025 · On disk','movie-detail',1],
    ['Episodes','Signal Fire','Harbor Lights · S02E03','tv-detail?episode=S02E03',0],
    ['Torrents','Harbor Lights S02E03 2160p WEB-DL','ATH · Downloading','torrent',-1],
  ];
  screen({id:'global',title:'Recherche globale',group:flows,shell:'none',related:['torrents','tv-detail','movie-detail'],
    note:'La barre globale prend la largeur et ouvre directement le résultat. Les films, séries, épisodes et torrents restent regroupés par type.',
    render:() => stack('<h1 class="sr-only">Search QWB</h1>',`<div class="q-line">${nav('torrents','Back',{icon:'arrow-left',className:'icon-only'})}${field('Search QWB',{attrs:'data-global-query'})}</div>`,
      `<div class="q-stack" data-global-results>${globalResults.map(([label,title,subtitle,href,art])=>`<div class="q-stack tight" data-global-result="${esc(`${title} ${subtitle}`.toLowerCase())}">${sub(label)}${list([row({title,subtitle,href,leading:art < 0 ? i('transfer') : poster(art),trailing:i('chevron-right',16)})])}</div>`).join('')}<p class="q-empty" data-global-empty hidden>No results</p></div>`),
  });

  screen({id:'refresh',title:'Actualisation de la Library',group:flows,shell:'none',related:['files','tv','movies'],
    note:'Chaque source présente sa propre date et sa progression dans le panneau. Les statuts restent visibles en cas de donnée ancienne.',
    render:() => stack(sheet('Library refresh','files'),list([
      ['Movie files','Today, 13:15','folder'],['TV show files','Today, 13:08','folders'],['Torrent state','Today, 13:21','transfer'],['TMDB metadata','Yesterday, 21:00 · Stale','movie'],['TVDB metadata','Today, 12:30','device-tv'],['MediaInfo','Today, 11:42','scan'],
    ].map(([label,time,icon]) => row({title:label,subtitle:time,leading:i(icon),trailing:btn(`Refresh ${label}`,{icon:'refresh',className:'icon-only',action:'refresh-item'})}))),
    `<div class="q-card q-stack tight" data-refresh-progress hidden>${sub('Refreshing',pill('In progress','purple'))}${progress(56)}<p class="q-minor">Reading existing library data</p></div>`),
  });
})();
