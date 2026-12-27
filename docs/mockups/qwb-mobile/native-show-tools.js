(() => {
  'use strict';

  const {esc, i} = window.QWB;
  const filters = {
    all: {label: 'All episodes', icon: 'list'},
    missing: {label: 'Missing files', icon: 'circle-minus'},
    present: {label: 'On disk', icon: 'file-check'},
    torrent: {label: 'With torrent', icon: 'link'},
    archived: {label: 'In archive', icon: 'bookmark'},
  };
  const views = {
    'tv-detail': {back: 'tv', label: 'TV Shows', filters: ['all', 'missing', 'present', 'torrent']},
    'youtube-detail': {back: 'youtube', label: 'YouTube', filters: ['all', 'present', 'archived', 'missing']},
  };
  const orders = {
    newest: {label: 'Newest first', icon: 'arrow-down'},
    oldest: {label: 'Oldest first', icon: 'arrow-up'},
  };
  const menus = {
    filter: {label: 'Filter episodes', icon: 'adjustments-horizontal'},
    sort: {label: 'Sort episodes', icon: 'arrows-sort'},
    actions: {label: 'Show actions', icon: 'dots'},
  };
  const preferences = new Map();
  let attached;

  function toolbar(screen) {
    const view = views[screen.id];
    if (!view) return '';
    return `<div class="n-show-toolbar" data-n-show-tools="${screen.id}">
      <a class="n-show-back" href="#${view.back}" aria-label="Back to ${view.label}" title="Back to ${view.label}">${i('arrow-left', 18)}</a>
      <span class="n-show-title" aria-hidden="true"></span>
      <div class="n-show-cluster" role="group" aria-label="Show controls">
        ${Object.entries(menus).map(([key, {label, icon}]) => `<button type="button" class="n-show-trigger" data-n-show-trigger="${key}"
          aria-label="${label}" title="${label}" aria-haspopup="menu" aria-expanded="false" aria-controls="n-show-panel">${i(icon, 19)}</button>`).join('')}
        <div id="n-show-panel" class="n-show-panel" role="menu" hidden></div>
      </div>
    </div>`;
  }

  function describeEpisode(nodes) {
    const item = nodes[0];
    const text = [...item.querySelectorAll('summary, .q-row-title, .q-row-sub, .q-chip, .q-btn')]
      .map((node) => node.textContent.trim()).join(' ');
    return {
      nodes, text,
      present: /\bon disk\b|\d(?:\.\d+)?\s+GB\b/i.test(text),
      torrent: /\b\d+ linked torrents?\b/i.test(text),
      archived: /\barchived\b/i.test(text),
      focused: item.classList.contains('q-row-focused'),
    };
  }

  function episodeGroups(list) {
    const groups = [];
    for (const child of list.children) {
      if (child.matches('.q-row, details') || groups.length === 0) groups.push([child]);
      else groups.at(-1).push(child);
    }
    return groups.map(describeEpisode);
  }

  function searchPattern(value) {
    const query = value.trim();
    if (!query.startsWith('/')) return {matches: (text) => text.toLowerCase().includes(query.toLowerCase())};
    const last = query.lastIndexOf('/');
    const flags = query.slice(last + 1);
    const backslashes = query.slice(0, last).match(/\\+$/)?.[0].length ?? 0;
    const delimited = last > 0 && /^[dgimsuvy]*$/.test(flags) && backslashes % 2 === 0;
    try {
      const regex = new RegExp(query.slice(1, delimited ? last : undefined), delimited ? flags || 'i' : 'i');
      return {matches: (text) => { regex.lastIndex = 0; return regex.test(text); }};
    } catch {
      return {matches: () => false, error: 'Enter a valid regular expression.'};
    }
  }

  function isAvailable(episode, filter) {
    if (filter === 'all') return true;
    if (filter === 'missing') return !episode.present;
    return episode[filter];
  }

  function setTriggerState(key, value, selected) {
    const button = attached.triggers[key];
    button.toggleAttribute('data-active', selected);
    const label = selected ? `${menus[key].label}: ${value}` : menus[key].label;
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function applyFilters(revealFocused = false) {
    const {state, groups, extraEpisodes, otherSeasons, list, seasonHeading, search, feedback, clear, output} = attached;
    const {matches, error} = searchPattern(state.query);
    const narrowing = state.filter !== 'all' || Boolean(state.query.trim());
    function countVisible(episodes) {
      let total = 0;
      for (const episode of episodes) {
        const show = (revealFocused && episode.focused) || (isAvailable(episode, state.filter) && matches(episode.text));
        if (show) total += 1;
        episode.nodes.forEach((node) => { node.hidden = !show; });
      }
      return total;
    }
    const regular = countVisible(groups);
    const visible = regular + countVisible(extraEpisodes);
    list.hidden = regular === 0;
    if (seasonHeading) seasonHeading.hidden = list.hidden;
    for (const season of otherSeasons) season.hidden = narrowing;
    if (error) search.setAttribute('aria-invalid', 'true');
    else search.removeAttribute('aria-invalid');
    setTriggerState('filter', filters[state.filter].label, state.filter !== 'all');
    setTriggerState('sort', orders[state.order].label, state.order !== 'newest');
    const labels = [state.filter !== 'all' && filters[state.filter].label, state.order !== 'newest' && orders[state.order].label].filter(Boolean);
    if (narrowing) labels.push(visible ? `${visible} ${visible === 1 ? 'episode' : 'episodes'} shown` : 'No episodes match');
    output.textContent = error || labels.join(' · ');
    clear.hidden = !narrowing;
    feedback.hidden = !output.textContent;
  }

  function arrangeEpisodes(state, groups, list) {
    const ordered = state.order === 'oldest' ? [...groups].reverse() : groups;
    list.append(...ordered.flatMap(({nodes}) => nodes));
  }

  function detach() {
    if (!attached) return;
    close(false);
    const {groups, extraEpisodes, list, seasonHeading, otherSeasons, back, actions, feedback, search} = attached;
    if (list.isConnected) {
      arrangeEpisodes({order: 'newest'}, groups, list);
      for (const {nodes} of [...groups, ...extraEpisodes]) nodes.forEach((node) => { node.hidden = false; });
      for (const node of [list, seasonHeading, back, actions, ...otherSeasons]) if (node) node.hidden = false;
      if (attached.description) search.setAttribute('aria-describedby', attached.description);
      else search.removeAttribute('aria-describedby');
      search.removeAttribute('aria-invalid');
      feedback.remove();
    }
    attached = undefined;
  }

  function attach(screen, body) {
    detach();
    const view = views[screen.id];
    if (!view) return;
    const toolbar = document.querySelector(`[data-n-show-tools="${screen.id}"]`);
    const list = body.querySelector('.q-episode-list > .q-card');
    const search = body.querySelector('input[aria-label="Filter episodes"]');
    if (!toolbar || !list || !search) return;
    const state = preferences.get(screen.id) ?? {filter: 'all', order: 'newest', query: ''};
    preferences.set(screen.id, state);
    const back = body.querySelector('.screen-content > .q-stack > .q-back');
    const actions = body.querySelector('.q-detail-summary details.q-disclosure, .q-detail-layout > details.q-disclosure');
    const panel = toolbar.querySelector('.n-show-panel');
    toolbar.querySelector('.n-show-title').textContent = body.querySelector('h1')?.textContent ?? '';
    const triggers = Object.fromEntries([...toolbar.querySelectorAll('[data-n-show-trigger]')].map((button) => [button.dataset.nShowTrigger, button]));
    const feedback = document.createElement('div');
    feedback.className = 'n-show-feedback';
    feedback.innerHTML = `<output id="n-show-feedback" aria-live="polite"></output><button type="button" class="n-show-clear" data-n-show-clear>${i('x', 14)} Clear filters</button>`;
    search.closest('label').after(feedback);
    const description = search.getAttribute('aria-describedby') ?? '';
    search.setAttribute('aria-describedby', [description, 'n-show-feedback'].filter(Boolean).join(' '));
    search.value = state.query;
    if (back) back.hidden = true;
    if (actions) actions.hidden = true;
    if (!actions?.querySelector(':scope > .q-wrap')) triggers.actions.hidden = true;
    const episodeList = list.parentElement;
    const seasonHeading = episodeList.previousElementSibling?.matches('.q-sub') ? episodeList.previousElementSibling : undefined;
    const seasonDisclosures = [...episodeList.parentElement.children].filter((node) => node.matches('details.q-disclosure'));
    const individualEpisode = (node) => /^S\d+E\d+\b/.test(node.querySelector('.q-row-title')?.textContent ?? '');
    const extraEpisodes = seasonDisclosures.filter(individualEpisode).map((node) => describeEpisode([node]));
    const otherSeasons = seasonDisclosures.filter((node) => !individualEpisode(node));
    attached = {view, state, toolbar, list, search, panel, triggers, feedback, description, back, actions, seasonHeading, otherSeasons,
      groups: episodeGroups(list), extraEpisodes, output: feedback.querySelector('output'), clear: feedback.querySelector('button')};
    arrangeEpisodes(state, attached.groups, list);
    applyFilters(true);
    const requested = new URLSearchParams(location.hash.split('?')[1]).get('panel');
    if (Object.hasOwn(menus, requested) && !triggers[requested].hidden) openMenu(requested, false);
  }

  function close(restoreFocus) {
    if (!attached?.open) return false;
    const {panel, triggers, open, actionList, actions} = attached;
    if (actionList) {
      actionList.removeAttribute('role');
      actionList.querySelectorAll('[role="menuitem"]').forEach((item) => item.removeAttribute('role'));
      actionList.classList.remove('n-show-action-items');
      actions.append(actionList);
      attached.actionList = undefined;
    }
    triggers[open].setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    panel.replaceChildren();
    attached.open = undefined;
    if (restoreFocus && triggers[open].isConnected) triggers[open].focus({preventScroll: true});
    return true;
  }

  function choice(key, item, selected) {
    return `<button type="button" class="n-show-choice" role="menuitemradio" aria-checked="${selected}" data-n-show-choice="${key}">
      ${i(item.icon, 17)}<span>${esc(item.label)}</span><span class="n-show-check">${selected ? i('check', 16) : ''}</span>
    </button>`;
  }

  function openMenu(menu, focus = true) {
    const wasOpen = attached.open === menu;
    close(wasOpen);
    if (wasOpen) return;
    const {state, panel, triggers, view, actions} = attached;
    attached.open = menu;
    panel.setAttribute('aria-label', menus[menu].label);
    if (menu === 'actions') {
      const list = actions.querySelector(':scope > .q-wrap');
      list.classList.add('n-show-action-items');
      list.setAttribute('role', 'presentation');
      list.querySelectorAll('a,button').forEach((item) => {
        item.setAttribute('role', 'menuitem');
        item.toggleAttribute('data-destructive', ['Delete series', 'Remove source'].includes(item.textContent.trim()));
      });
      panel.append(list);
      attached.actionList = list;
    } else {
      const entries = menu === 'filter' ? view.filters.map((key) => [key, filters[key]]) : Object.entries(orders);
      const selected = menu === 'filter' ? state.filter : state.order;
      panel.innerHTML = entries.map(([key, item]) => choice(key, item, key === selected)).join('');
    }
    panel.hidden = false;
    triggers[menu].setAttribute('aria-expanded', 'true');
    if (focus) (panel.querySelector('[aria-checked="true"]') ?? panel.querySelector('a,button'))?.focus({preventScroll: true});
  }

  document.addEventListener('input', ({target}) => {
    if (target !== attached?.search) return;
    attached.state.query = target.value;
    applyFilters();
  });

  document.addEventListener('click', ({target}) => {
    if (!attached || !(target instanceof Element)) return;
    const trigger = target.closest('[data-n-show-trigger]');
    if (trigger && attached.toolbar.contains(trigger)) {
      openMenu(trigger.dataset.nShowTrigger);
      return;
    }
    if (attached.clear.contains(target)) {
      attached.state.filter = 'all';
      attached.state.query = '';
      attached.search.value = '';
      applyFilters();
      close(false);
      attached.search.focus({preventScroll: true});
      return;
    }
    if (!attached.open) return;
    const option = target.closest('[data-n-show-choice]');
    if (option && attached.panel.contains(option)) {
      if (attached.open === 'filter') attached.state.filter = option.dataset.nShowChoice;
      else {
        attached.state.order = option.dataset.nShowChoice;
        arrangeEpisodes(attached.state, attached.groups, attached.list);
      }
      applyFilters();
      close(true);
    } else if (!attached.panel.contains(target) || target.closest('[role="menuitem"]')) close(false);
  });

  document.addEventListener('keydown', (event) => {
    if (!attached?.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const options = [...attached.panel.querySelectorAll('a,button')];
    const current = options.indexOf(document.activeElement);
    if (current === -1) return;
    const positions = {ArrowDown: (current + 1) % options.length, ArrowUp: (current - 1 + options.length) % options.length,
      Home: 0, End: options.length - 1};
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    options[positions[event.key]].focus();
  }, true);

  window.QWB.nativeShowTools = {toolbar, attach, dismiss: () => close(true)};
})();
